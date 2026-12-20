// Minimal standalone stdio JSON-RPC 2.0 thin bridge for Gildstep Local MCP.
// STRICT SECURITY INVARIANT: NEVER opens SQLite directly; forwards all requests exclusively
// to the SecurityGuard-protected loopback HTTP channel (127.0.0.1) with Bearer authentication.

import { request as httpRequest } from 'node:http'
import { createInterface } from 'node:readline'

export const DEFAULT_STDIO_BRIDGE_TIMEOUT_MS = 95_000
export const MIN_STDIO_BRIDGE_TIMEOUT_MS = 1_000
export const MAX_STDIO_BRIDGE_TIMEOUT_MS = 600_000

export interface StdioBridgeConfig {
  port: number
  token: string
  timeoutMs?: number
}

export function resolveStdioBridgeTimeoutMs(raw?: string | number | null): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_STDIO_BRIDGE_TIMEOUT_MS
  const parsed = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (!Number.isFinite(parsed) || parsed < MIN_STDIO_BRIDGE_TIMEOUT_MS) {
    return DEFAULT_STDIO_BRIDGE_TIMEOUT_MS
  }
  return Math.min(MAX_STDIO_BRIDGE_TIMEOUT_MS, Math.trunc(parsed))
}

export function forwardJsonRpcToLoopback(
  config: StdioBridgeConfig,
  rawLine: string
): Promise<string> {
  const timeoutMs = resolveStdioBridgeTimeoutMs(config.timeoutMs)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port: config.port,
        path: '/mcp',
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${config.port}`,
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.token}`,
          'Content-Length': Buffer.byteLength(rawLine, 'utf8')
        },
        timeout: timeoutMs
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      }
    )
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('Loopback MCP request timed out')))
    req.write(rawLine)
    req.end()
  })
}

export function startStdioBridge(config: StdioBridgeConfig): void {
  const rl = createInterface({ input: process.stdin, terminal: false })
  rl.on('line', async (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    try {
      const response = await forwardJsonRpcToLoopback(config, trimmed)
      process.stdout.write(`${response}\n`)
    } catch (err) {
      const fallback = JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : 'Gildstep local MCP unreachable'
        }
      })
      process.stdout.write(`${fallback}\n`)
    }
  })
}

export function readStdioBridgeConfig(env: NodeJS.ProcessEnv): StdioBridgeConfig | null {
  const port = Number(env.GILDSTEP_MCP_PORT ?? env.FOLIO_MCP_PORT ?? '19450')
  const token = env.GILDSTEP_MCP_TOKEN ?? env.FOLIO_MCP_TOKEN
  if (!token?.trim() || !Number.isInteger(port) || port < 1024 || port > 65535) return null
  const timeoutMs = resolveStdioBridgeTimeoutMs(env.GILDSTEP_MCP_TIMEOUT_MS)
  return { port, token, timeoutMs }
}

// Run when executed directly as a standalone thin bridge CLI
if (typeof require !== 'undefined' && require.main === module) {
  const config = readStdioBridgeConfig(process.env)
  if (!config) {
    process.stderr.write('Set GILDSTEP_MCP_TOKEN and a valid GILDSTEP_MCP_PORT (default 19450).\n')
    process.exit(1)
  }
  startStdioBridge(config)
}
