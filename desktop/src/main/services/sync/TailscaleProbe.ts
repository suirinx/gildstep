// Tailscale Schema-Tolerant Probe & Serve/Direct-IP Host Planner (Task 15-desktop, docs/sync-protocol-v1.md §8.3).
// - Tolerates unknown/missing fields in `tailscale status --json` and `tailscale serve status --json`.
// - NEVER persists peer lists to disk and NEVER writes real hostnames or tailnet names into logs.
// - Enforces Mode A (`127.0.0.1:<port>` + opt-in non-clobbering Serve HTTPS with CT privacy warning)
//   and Mode B (strict confirmed Tailscale interface IP bind, ZERO 0.0.0.0 wildcards).

import { execFile } from 'node:child_process'
import {
  assertPolicyListenerBindAddress,
  isTailscaleHostname,
  isTailscaleIpv4,
  isTailscaleIpv6
} from './NetworkPolicies'
import { SyncTransportError } from './SyncTransport'

export const TAILSCALE_SERVE_CT_PRIVACY_WARNING =
  'Enabling Tailscale Serve HTTPS requests a TLS certificate for your *.ts.net MagicDNS name, which is recorded in public Certificate Transparency (CT) logs. Prefer Direct IP mode if you do not want your MagicDNS hostname published to CT logs.' as const

export interface TailscaleProbeResult {
  installed: boolean
  running: boolean
  backendState: string
  selfTailscaleIpv4: string | null
  selfTailscaleIpv6: string | null
  selfTailscaleIps: string[]
  selfMagicDnsName: string | null
  /** Count only — peer hostnames/IPs are NEVER persisted or logged! */
  peerCount: number
  errorCode: string | null
}

export interface RedactedTailscaleLogSummary {
  installed: boolean
  running: boolean
  backendState: string
  hasIpv4: boolean
  hasIpv6: boolean
  hasMagicDns: boolean
  peerCount: number
  errorCode: string | null
}

export interface TailscaleServeStatusResult {
  available: boolean
  hasExistingRules: boolean
  occupiedTcpPorts: number[]
  occupiedWebPaths: string[]
  rawRuleCount: number
}

export interface TailscaleHostPlan {
  mode: 'serve_https' | 'direct_ip'
  bindHost: string
  bindPort: number
  advertisedBaseUrl: string
  ctPrivacyWarning: string | null
  serveCommandArgs: string[] | null
}

export type ExecCliFn = (
  command: string,
  args: readonly string[],
  timeoutMs: number
) => Promise<{ stdout: string; stderr: string; exitCode: number }>

export function defaultExecCli(
  command: string,
  args: readonly string[],
  timeoutMs: number
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const code = (err as NodeJS.ErrnoException).code
          if (code === 'ENOENT') {
            reject(err)
            return
          }
          resolve({
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? err.message),
            exitCode: typeof (err as { code?: unknown }).code === 'number' ? Number((err as { code?: unknown }).code) : 1
          })
          return
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), exitCode: 0 })
      }
    )
  })
}

/**
 * Schema-tolerant parser for `tailscale status --json`.
 * Ignores unknown/future fields, survives missing optional properties, and NEVER extracts/persists peer lists.
 */
export function parseTailscaleStatusJson(rawJson: string): TailscaleProbeResult {
  try {
    const parsed = JSON.parse(rawJson) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        installed: true,
        running: false,
        backendState: 'InvalidResponse',
        selfTailscaleIpv4: null,
        selfTailscaleIpv6: null,
        selfTailscaleIps: [],
        selfMagicDnsName: null,
        peerCount: 0,
        errorCode: 'PARSE_ERROR'
      }
    }

    const obj = parsed as Record<string, unknown>
    const backendState =
      typeof obj.BackendState === 'string' && obj.BackendState.trim().length > 0
        ? obj.BackendState.trim()
        : 'Unknown'
    const running = backendState === 'Running'

    const selfObj =
      obj.Self && typeof obj.Self === 'object' && !Array.isArray(obj.Self)
        ? (obj.Self as Record<string, unknown>)
        : null

    const rawIps: string[] = []
    if (Array.isArray(obj.TailscaleIPs)) {
      for (const ip of obj.TailscaleIPs) {
        if (typeof ip === 'string') rawIps.push(ip.trim())
      }
    }
    if (selfObj && Array.isArray(selfObj.TailscaleIPs)) {
      for (const ip of selfObj.TailscaleIPs) {
        if (typeof ip === 'string') rawIps.push(ip.trim())
      }
    }

    const validIps = [...new Set(rawIps.filter((ip) => isTailscaleIpv4(ip) || isTailscaleIpv6(ip)))]
    const selfTailscaleIpv4 = validIps.find((ip) => isTailscaleIpv4(ip)) ?? null
    const selfTailscaleIpv6 = validIps.find((ip) => isTailscaleIpv6(ip)) ?? null

    let selfMagicDnsName: string | null = null
    if (selfObj && typeof selfObj.DNSName === 'string') {
      const candidate = selfObj.DNSName.trim().replace(/\.$/, '').toLowerCase()
      if (isTailscaleHostname(candidate)) {
        selfMagicDnsName = candidate
      }
    }

    const peerCount =
      obj.Peer && typeof obj.Peer === 'object' && !Array.isArray(obj.Peer)
        ? Object.keys(obj.Peer as Record<string, unknown>).length
        : 0

    return {
      installed: true,
      running,
      backendState,
      selfTailscaleIpv4,
      selfTailscaleIpv6,
      selfTailscaleIps: validIps,
      selfMagicDnsName,
      peerCount,
      errorCode: null
    }
  } catch {
    return {
      installed: true,
      running: false,
      backendState: 'InvalidJson',
      selfTailscaleIpv4: null,
      selfTailscaleIpv6: null,
      selfTailscaleIps: [],
      selfMagicDnsName: null,
      peerCount: 0,
      errorCode: 'PARSE_ERROR'
    }
  }
}

/**
 * Strips all hostnames, tailnet domains, and IPs before writing diagnostic logs.
 */
export function redactTailscaleStatusForLog(
  status: TailscaleProbeResult
): RedactedTailscaleLogSummary {
  return {
    installed: status.installed,
    running: status.running,
    backendState: status.backendState,
    hasIpv4: status.selfTailscaleIpv4 !== null,
    hasIpv6: status.selfTailscaleIpv6 !== null,
    hasMagicDns: status.selfMagicDnsName !== null,
    peerCount: status.peerCount,
    errorCode: status.errorCode
  }
}

export async function probeTailscaleStatus(options?: {
  execFn?: ExecCliFn
  timeoutMs?: number
}): Promise<TailscaleProbeResult> {
  const execFn = options?.execFn ?? defaultExecCli
  const timeoutMs = options?.timeoutMs ?? 3000
  try {
    const res = await execFn('tailscale', ['status', '--json'], timeoutMs)
    if (res.stdout.trim().length > 0) {
      return parseTailscaleStatusJson(res.stdout)
    }
    return {
      installed: true,
      running: false,
      backendState: 'Stopped',
      selfTailscaleIpv4: null,
      selfTailscaleIpv6: null,
      selfTailscaleIps: [],
      selfMagicDnsName: null,
      peerCount: 0,
      errorCode: res.exitCode !== 0 ? 'CLI_NONZERO' : 'EMPTY_OUTPUT'
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') {
      return {
        installed: false,
        running: false,
        backendState: 'NotInstalled',
        selfTailscaleIpv4: null,
        selfTailscaleIpv6: null,
        selfTailscaleIps: [],
        selfMagicDnsName: null,
        peerCount: 0,
        errorCode: 'NOT_INSTALLED'
      }
    }
    return {
      installed: true,
      running: false,
      backendState: 'Unavailable',
      selfTailscaleIpv4: null,
      selfTailscaleIpv6: null,
      selfTailscaleIps: [],
      selfMagicDnsName: null,
      peerCount: 0,
      errorCode: code ?? 'PROBE_FAILED'
    }
  }
}

/**
 * Schema-tolerant parser for `tailscale serve status --json` to detect existing user Serve rules
 * and prevent Gildstep from EVER clobbering user Serve configurations.
 */
export function parseTailscaleServeStatusJson(rawJson: string): TailscaleServeStatusResult {
  const trimmed = rawJson.trim()
  if (!trimmed || trimmed === '{}') {
    return {
      available: true,
      hasExistingRules: false,
      occupiedTcpPorts: [],
      occupiedWebPaths: [],
      rawRuleCount: 0
    }
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        available: false,
        hasExistingRules: false,
        occupiedTcpPorts: [],
        occupiedWebPaths: [],
        rawRuleCount: 0
      }
    }
    const obj = parsed as Record<string, unknown>
    const occupiedPorts = new Set<number>()
    const occupiedPaths = new Set<string>()
    let ruleCount = 0

    if (obj.TCP && typeof obj.TCP === 'object' && !Array.isArray(obj.TCP)) {
      for (const portKey of Object.keys(obj.TCP as Record<string, unknown>)) {
        const portNum = Number.parseInt(portKey, 10)
        if (Number.isInteger(portNum) && portNum > 0) {
          occupiedPorts.add(portNum)
          ruleCount += 1
        }
      }
    }

    if (obj.Web && typeof obj.Web === 'object' && !Array.isArray(obj.Web)) {
      for (const [hostPort, webEntry] of Object.entries(obj.Web as Record<string, unknown>)) {
        const colonIdx = hostPort.lastIndexOf(':')
        if (colonIdx > 0) {
          const portNum = Number.parseInt(hostPort.slice(colonIdx + 1), 10)
          if (Number.isInteger(portNum) && portNum > 0) occupiedPorts.add(portNum)
        }
        if (webEntry && typeof webEntry === 'object' && !Array.isArray(webEntry)) {
          const handlers = (webEntry as Record<string, unknown>).Handlers
          if (handlers && typeof handlers === 'object' && !Array.isArray(handlers)) {
            for (const mountPath of Object.keys(handlers as Record<string, unknown>)) {
              occupiedPaths.add(mountPath)
              ruleCount += 1
            }
          }
        }
      }
    }

    return {
      available: true,
      hasExistingRules: ruleCount > 0,
      occupiedTcpPorts: [...occupiedPorts].sort((a, b) => a - b),
      occupiedWebPaths: [...occupiedPaths].sort(),
      rawRuleCount: ruleCount
    }
  } catch {
    return {
      available: false,
      hasExistingRules: false,
      occupiedTcpPorts: [],
      occupiedWebPaths: [],
      rawRuleCount: 0
    }
  }
}

export async function probeTailscaleServeStatus(options?: {
  execFn?: ExecCliFn
  timeoutMs?: number
}): Promise<TailscaleServeStatusResult> {
  const execFn = options?.execFn ?? defaultExecCli
  const timeoutMs = options?.timeoutMs ?? 3000
  try {
    const res = await execFn('tailscale', ['serve', 'status', '--json'], timeoutMs)
    if (res.exitCode !== 0 && !res.stdout.trim()) {
      return {
        available: false,
        hasExistingRules: false,
        occupiedTcpPorts: [],
        occupiedWebPaths: [],
        rawRuleCount: 0
      }
    }
    return parseTailscaleServeStatusJson(res.stdout)
  } catch {
    return {
      available: false,
      hasExistingRules: false,
      occupiedTcpPorts: [],
      occupiedWebPaths: [],
      rawRuleCount: 0
    }
  }
}

/**
 * Produces a policy-compliant host plan for Tailscale Direct Sync:
 * - Mode A (`serve_https`): binds `SyncHttpServer` strictly to `127.0.0.1:<port>`, requires explicit
 *   user opt-in + CT privacy warning, and REFUSES to clobber existing Serve rules on the target port/path!
 * - Mode B (`direct_ip`): binds `SyncHttpServer` strictly to a confirmed local Tailscale interface IP
 *   (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`) — NEVER `0.0.0.0`!
 */
export function planTailscaleSyncHost(input: {
  probe: TailscaleProbeResult
  serveStatus?: TailscaleServeStatusResult
  preferredMode: 'serve_https' | 'direct_ip'
  localPort: number
  serveHttpsPort?: number
  optInServeConfirmed?: boolean
}): TailscaleHostPlan {
  if (!input.probe.installed || !input.probe.running) {
    throw new SyncTransportError(
      'NETWORK_ERROR',
      `Tailscale is not running (state: ${input.probe.backendState})`,
      { retryable: false }
    )
  }

  if (input.preferredMode === 'serve_https') {
    if (!input.optInServeConfirmed) {
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        'Tailscale Serve HTTPS requires explicit user opt-in after acknowledging CT privacy notice',
        { retryable: false }
      )
    }
    if (!input.probe.selfMagicDnsName) {
      throw new SyncTransportError(
        'NETWORK_ERROR',
        'Tailscale MagicDNS hostname is unavailable; switch to Direct IP mode',
        { retryable: false }
      )
    }
    const httpsPort = input.serveHttpsPort ?? 8443
    if (input.serveStatus?.occupiedTcpPorts.includes(httpsPort)) {
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        `Refusing to overwrite existing Tailscale Serve rule on port ${httpsPort}; choose a free port or Direct IP mode`,
        { retryable: false }
      )
    }

    const bindHost = assertPolicyListenerBindAddress('TailscalePolicy', '127.0.0.1', {
      mode: 'serve_loopback'
    })
    const portSuffix = httpsPort === 443 ? '' : `:${httpsPort}`
    return {
      mode: 'serve_https',
      bindHost,
      bindPort: input.localPort,
      advertisedBaseUrl: `https://${input.probe.selfMagicDnsName}${portSuffix}`,
      ctPrivacyWarning: TAILSCALE_SERVE_CT_PRIVACY_WARNING,
      serveCommandArgs: [
        'serve',
        '--bg',
        `--https=${httpsPort}`,
        `http://127.0.0.1:${input.localPort}`
      ]
    }
  }

  // Mode B: Direct IP on confirmed Tailscale virtual interface IP (NEVER 0.0.0.0!)
  const chosenIp = input.probe.selfTailscaleIpv4 ?? input.probe.selfTailscaleIpv6
  if (!chosenIp) {
    throw new SyncTransportError(
      'NETWORK_ERROR',
      'No confirmed Tailscale interface IP (100.64.0.0/10 or fd7a:115c:a1e0::/48) detected',
      { retryable: false }
    )
  }

  const bindHost = assertPolicyListenerBindAddress('TailscalePolicy', chosenIp, {
    mode: 'direct_ip',
    confirmedInterfaceIps: input.probe.selfTailscaleIps
  })
  const formattedHost = bindHost.includes(':') ? `[${bindHost}]` : bindHost
  return {
    mode: 'direct_ip',
    bindHost,
    bindPort: input.localPort,
    advertisedBaseUrl: `http://${formattedHost}:${input.localPort}`,
    ctPrivacyWarning: null,
    serveCommandArgs: null
  }
}
