import { describe, expect, it } from 'vitest'
import {
  TAILSCALE_SERVE_CT_PRIVACY_WARNING,
  TailscaleTransport,
  parseTailscaleServeStatusJson,
  parseTailscaleStatusJson,
  planTailscaleSyncHost,
  probeTailscaleStatus,
  redactTailscaleStatusForLog
} from '../../src/main/services/sync'

describe('Task 15-Desktop: TailscaleProbe (Schema-Tolerant, Zero Hostname Log Leak, Non-Clobber Serve) & TailscaleTransport', () => {
  it('parses tailscale status --json schema-tolerantly with unknown/future fields and redacts hostnames/tailnet names from logs', () => {
    const futureStatusJson = JSON.stringify({
      Version: '1.99.0-future',
      BackendState: 'Running',
      UnknownFutureTopLevelField: { nested: [1, 2, 3] },
      TailscaleIPs: ['100.88.12.34', 'fd7a:115c:a1e0::1234', '192.168.1.99'],
      Self: {
        ID: 'node-self-1',
        HostName: 'secret-workstation-hostname',
        DNSName: 'secret-workstation.tail998877.ts.net.',
        TailscaleIPs: ['100.88.12.34', 'fd7a:115c:a1e0::1234'],
        FutureNestedBlob: true
      },
      Peer: {
        peerKeyA: { HostName: 'wife-iphone', DNSName: 'wife-iphone.tail998877.ts.net.' },
        peerKeyB: { HostName: 'office-nas', DNSName: 'office-nas.tail998877.ts.net.' }
      }
    })

    const parsed = parseTailscaleStatusJson(futureStatusJson)
    expect(parsed.installed).toBe(true)
    expect(parsed.running).toBe(true)
    expect(parsed.selfTailscaleIpv4).toBe('100.88.12.34')
    expect(parsed.selfTailscaleIpv6).toBe('fd7a:115c:a1e0::1234')
    // Non-Tailscale RFC1918 IP filtered out strictly
    expect(parsed.selfTailscaleIps).toEqual(['100.88.12.34', 'fd7a:115c:a1e0::1234'])
    expect(parsed.selfMagicDnsName).toBe('secret-workstation.tail998877.ts.net')
    expect(parsed.peerCount).toBe(2)

    // Redacted log output MUST contain ZERO real hostnames, tailnet names, or IPs!
    const logSummary = JSON.stringify(redactTailscaleStatusForLog(parsed))
    expect(logSummary).not.toContain('secret-workstation')
    expect(logSummary).not.toContain('tail998877')
    expect(logSummary).not.toContain('100.88.12.34')
    expect(logSummary).not.toContain('wife-iphone')

    // Missing optional fields & stopped state degrade cleanly
    const stopped = parseTailscaleStatusJson(JSON.stringify({ BackendState: 'Stopped' }))
    expect(stopped.running).toBe(false)
    expect(stopped.selfTailscaleIps).toEqual([])
    expect(stopped.peerCount).toBe(0)

    // Corrupt JSON degrades cleanly
    const corrupt = parseTailscaleStatusJson('{bad json')
    expect(corrupt.running).toBe(false)
    expect(corrupt.errorCode).toBe('PARSE_ERROR')
  })

  it('degrades gracefully when tailscale CLI is absent (ENOENT) and runs live local probe safely', async () => {
    const missing = await probeTailscaleStatus({
      execFn: async () => {
        const err = new Error('spawn tailscale ENOENT') as NodeJS.ErrnoException
        err.code = 'ENOENT'
        throw err
      }
    })
    expect(missing.installed).toBe(false)
    expect(missing.running).toBe(false)
    expect(missing.errorCode).toBe('NOT_INSTALLED')

    // Live host probe (must never throw whether Tailscale is installed/running or not!)
    const live = await probeTailscaleStatus({ timeoutMs: 2500 })
    expect(typeof live.installed).toBe('boolean')
    expect(typeof live.running).toBe('boolean')
  })

  it('enforces Mode A (127.0.0.1 + opt-in Serve + CT warning + non-clobber guard) and Mode B (confirmed Tailscale IP, zero 0.0.0.0)', () => {
    const probe = parseTailscaleStatusJson(
      JSON.stringify({
        BackendState: 'Running',
        Self: {
          DNSName: 'gildstep-pc.tailabc.ts.net.',
          TailscaleIPs: ['100.101.202.5']
        }
      })
    )

    const existingServe = parseTailscaleServeStatusJson(
      JSON.stringify({
        TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
        Web: {
          'gildstep-pc.tailabc.ts.net:443': {
            Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } }
          }
        }
      })
    )
    expect(existingServe.hasExistingRules).toBe(true)
    expect(existingServe.occupiedTcpPorts).toEqual([443, 8443])

    // Mode A without user opt-in MUST fail!
    expect(() =>
      planTailscaleSyncHost({
        probe,
        serveStatus: existingServe,
        preferredMode: 'serve_https',
        localPort: 47821,
        serveHttpsPort: 9443,
        optInServeConfirmed: false
      })
    ).toThrow(/opt-in/i)

    // Mode A targeting occupied port 8443 MUST refuse to clobber existing Serve rule!
    expect(() =>
      planTailscaleSyncHost({
        probe,
        serveStatus: existingServe,
        preferredMode: 'serve_https',
        localPort: 47821,
        serveHttpsPort: 8443,
        optInServeConfirmed: true
      })
    ).toThrow(/existing Tailscale Serve rule/i)

    // Mode A on unoccupied port 9443 with opt-in binds strictly to 127.0.0.1 and includes CT privacy warning!
    const modeA = planTailscaleSyncHost({
      probe,
      serveStatus: existingServe,
      preferredMode: 'serve_https',
      localPort: 47821,
      serveHttpsPort: 9443,
      optInServeConfirmed: true
    })
    expect(modeA.bindHost).toBe('127.0.0.1')
    expect(modeA.advertisedBaseUrl).toBe('https://gildstep-pc.tailabc.ts.net:9443')
    expect(modeA.ctPrivacyWarning).toBe(TAILSCALE_SERVE_CT_PRIVACY_WARNING)

    // Mode B binds strictly to confirmed Tailscale interface IP (never 0.0.0.0!)
    const modeB = planTailscaleSyncHost({
      probe,
      preferredMode: 'direct_ip',
      localPort: 47821
    })
    expect(modeB.bindHost).toBe('100.101.202.5')
    expect(modeB.advertisedBaseUrl).toBe('http://100.101.202.5:47821')
    expect(modeB.ctPrivacyWarning).toBeNull()
  })

  it('TailscaleTransport enforces TailscalePolicy strictly on outbound URLs', () => {
    expect(new TailscaleTransport({ baseUrl: 'http://100.101.202.5:47821' }).policy).toBe('TailscalePolicy')
    expect(new TailscaleTransport({ baseUrl: 'https://desk.tailabc.ts.net:8443' }).policy).toBe('TailscalePolicy')
    expect(new TailscaleTransport({ baseUrl: 'http://[fd7a:115c:a1e0::5]:47821' }).policy).toBe('TailscalePolicy')

    // Rejects RFC1918 LAN IP, public IP, link-local, plaintext *.ts.net, and embedded creds!
    expect(() => new TailscaleTransport({ baseUrl: 'http://192.168.1.10:47821' })).toThrow()
    expect(() => new TailscaleTransport({ baseUrl: 'https://8.8.8.8:47821' })).toThrow()
    expect(() => new TailscaleTransport({ baseUrl: 'http://169.254.10.10:47821' })).toThrow()
    expect(() => new TailscaleTransport({ baseUrl: 'http://desk.tailabc.ts.net:8443' })).toThrow(/https/i)
    expect(() => new TailscaleTransport({ baseUrl: 'http://user:pass@100.101.202.5:47821' })).toThrow(/credentials/i)
  })
})
