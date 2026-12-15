import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  BUILTIN_DECLARATIVE_STRATEGIES,
  MAX_CUSTOM_STRATEGIES_PER_DOC,
  customStrategyDefinitionSchema,
  isBuiltinDeclarativeStrategyId,
  mergeCustomStrategies,
  parseCustomStrategyDocument,
  serializeStrategiesToJson,
  serializeStrategiesToYaml,
  type CustomStrategyDefinition
} from '../../../shared/engine/strategyRegistry'
import type {
  CustomStrategyListResult,
  DeleteCustomStrategyResult,
  ExportCustomStrategiesResult,
  ImportCustomStrategiesResult
} from '../../../shared/types/domain'

export const CUSTOM_STRATEGIES_FILENAME = 'custom-strategies.json' as const
export const CUSTOM_STRATEGIES_STORE_VERSION = 1 as const

export type CustomStrategyStoreErrorCode = 'VALIDATION_ERROR' | 'NOT_FOUND' | 'IO_ERROR'

export class CustomStrategyStoreError extends Error {
  public readonly code: CustomStrategyStoreErrorCode

  constructor(code: CustomStrategyStoreErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'CustomStrategyStoreError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

export interface CustomStrategyStoreOptions {
  /** Directory where `custom-strategies.json` is atomically persisted (typically `storagePaths.securityDir`). */
  storageDir: string
  fileName?: string
  nowProvider?: () => Date
}

interface PersistedCustomStrategiesFile {
  formatVersion: number
  updatedAt: string
  strategies: CustomStrategyDefinition[]
}

function writeJsonAtomically(filePath: string, payload: unknown): void {
  const resolved = path.resolve(filePath)
  const dir = path.dirname(resolved)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.hf-custom-strat-${process.pid}-${crypto.randomUUID()}.tmp`)
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 })
    const fd = fs.openSync(tmpPath, 'r+')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmpPath, resolved)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // ignore temp cleanup failure
    }
    throw new CustomStrategyStoreError(
      'IO_ERROR',
      `Failed to persist custom strategies atomically: ${err instanceof Error ? err.message : String(err)}`,
      err
    )
  }
}

/**
 * File-backed atomic store for user-defined declarative quant strategies (v1.5.0).
 * - Validates every imported and loaded strategy strictly via `parseCustomStrategyDocument` & `customStrategyDefinitionSchema`.
 * - Zero executable code / zero eval; immutable protection for the 10 built-in declarative strategies.
 * - Supports JSON and YAML subset import/export round-trips and clean recovery from missing/corrupted files.
 */
export class CustomStrategyStore {
  private readonly filePath: string
  private readonly nowProvider: () => Date

  constructor(options: CustomStrategyStoreOptions) {
    const fileName = options.fileName?.trim() || CUSTOM_STRATEGIES_FILENAME
    this.filePath = path.join(path.resolve(options.storageDir), fileName)
    this.nowProvider = options.nowProvider ?? (() => new Date())
  }

  public getFilePath(): string {
    return this.filePath
  }

  public getCustomStrategies(): CustomStrategyDefinition[] {
    if (!fs.existsSync(this.filePath)) {
      return []
    }
    try {
      const rawText = fs.readFileSync(this.filePath, 'utf-8')
      const parsedJson: unknown = JSON.parse(rawText)
      const rawList = Array.isArray(parsedJson)
        ? parsedJson
        : parsedJson &&
            typeof parsedJson === 'object' &&
            Array.isArray((parsedJson as { strategies?: unknown }).strategies)
          ? ((parsedJson as { strategies: unknown[] }).strategies)
          : []

      const valid: CustomStrategyDefinition[] = []
      const seenIds = new Set<string>()
      for (const item of rawList) {
        if (valid.length >= MAX_CUSTOM_STRATEGIES_PER_DOC) break
        const res = customStrategyDefinitionSchema.safeParse(item)
        if (!res.success) continue
        const def = res.data
        if (isBuiltinDeclarativeStrategyId(def.strategyId)) continue
        if (seenIds.has(def.strategyId)) continue
        seenIds.add(def.strategyId)
        valid.push(def)
      }
      return valid
    } catch {
      // Recover gracefully from corrupted JSON without crashing main process
      return []
    }
  }

  private saveCustomStrategies(strategies: readonly CustomStrategyDefinition[]): void {
    const payload: PersistedCustomStrategiesFile = {
      formatVersion: CUSTOM_STRATEGIES_STORE_VERSION,
      updatedAt: this.nowProvider().toISOString(),
      strategies: [...strategies]
    }
    writeJsonAtomically(this.filePath, payload)
  }

  public list(): CustomStrategyListResult {
    const customStrategies = this.getCustomStrategies()
    const mergedStrategies = mergeCustomStrategies(customStrategies)
    return {
      builtinCount: BUILTIN_DECLARATIVE_STRATEGIES.length,
      customCount: customStrategies.length,
      customStrategies,
      mergedStrategies
    }
  }

  public import(
    rawText: string,
    options?: { replaceExisting?: boolean }
  ): ImportCustomStrategiesResult {
    const parsed = parseCustomStrategyDocument(rawText)
    if (!parsed.ok) {
      throw new CustomStrategyStoreError('VALIDATION_ERROR', parsed.errors.join('; '))
    }

    const skippedBuiltinCollisionIds: string[] = []
    const incomingValid: CustomStrategyDefinition[] = []
    for (const def of parsed.strategies) {
      if (isBuiltinDeclarativeStrategyId(def.strategyId)) {
        skippedBuiltinCollisionIds.push(def.strategyId)
        continue
      }
      incomingValid.push(def)
    }

    const existing = this.getCustomStrategies()
    const replaceExisting = options?.replaceExisting === true

    if (incomingValid.length === 0) {
      return {
        importedCount: 0,
        updatedCount: 0,
        skippedBuiltinCollisionIds,
        importedIds: [],
        totalCustomCount: existing.length,
        customStrategies: existing,
        mergedStrategies: mergeCustomStrategies(existing)
      }
    }

    const byId = new Map<string, CustomStrategyDefinition>()
    if (!replaceExisting) {
      for (const cur of existing) {
        byId.set(cur.strategyId, cur)
      }
    }

    let importedCount = 0
    let updatedCount = 0
    const importedIds: string[] = []
    const existingIds = new Set(existing.map((s) => s.strategyId))

    for (const def of incomingValid) {
      const wasExisting = existingIds.has(def.strategyId)
      if (!replaceExisting && wasExisting) {
        updatedCount += 1
      } else {
        importedCount += 1
      }
      byId.set(def.strategyId, def)
      importedIds.push(def.strategyId)
    }

    const nextList = Array.from(byId.values())
    if (nextList.length > MAX_CUSTOM_STRATEGIES_PER_DOC) {
      throw new CustomStrategyStoreError(
        'VALIDATION_ERROR',
        `Total custom strategies (${nextList.length}) exceeds maximum limit of ${MAX_CUSTOM_STRATEGIES_PER_DOC}`
      )
    }

    this.saveCustomStrategies(nextList)

    return {
      importedCount,
      updatedCount,
      skippedBuiltinCollisionIds,
      importedIds,
      totalCustomCount: nextList.length,
      customStrategies: nextList,
      mergedStrategies: mergeCustomStrategies(nextList)
    }
  }

  public delete(id: string): DeleteCustomStrategyResult {
    const strategyId = id.trim()
    if (!strategyId) {
      throw new CustomStrategyStoreError('VALIDATION_ERROR', 'strategyId cannot be empty')
    }
    if (isBuiltinDeclarativeStrategyId(strategyId)) {
      throw new CustomStrategyStoreError(
        'VALIDATION_ERROR',
        `Cannot delete built-in declarative strategy "${strategyId}"`
      )
    }

    const existing = this.getCustomStrategies()
    const filtered = existing.filter((s) => s.strategyId !== strategyId)
    const deleted = filtered.length !== existing.length
    if (deleted) {
      this.saveCustomStrategies(filtered)
    }

    return {
      deleted,
      strategyId,
      remainingCustomCount: filtered.length
    }
  }

  public export(
    format: 'json' | 'yaml' = 'json',
    strategyIds?: readonly string[]
  ): ExportCustomStrategiesResult {
    let list = this.getCustomStrategies()
    if (strategyIds && strategyIds.length > 0) {
      const filterSet = new Set(strategyIds.map((id) => id.trim()).filter(Boolean))
      list = list.filter((s) => filterSet.has(s.strategyId))
    }

    const content =
      format === 'yaml' ? serializeStrategiesToYaml(list) : serializeStrategiesToJson(list)

    return {
      format,
      content,
      count: list.length,
      exportedAt: this.nowProvider().toISOString()
    }
  }
}

export function createCustomStrategyStore(
  options: CustomStrategyStoreOptions
): CustomStrategyStore {
  return new CustomStrategyStore(options)
}
