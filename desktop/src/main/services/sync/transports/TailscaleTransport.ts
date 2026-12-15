// Tailscale Native Direct Bidirectional Sync Transport (Task 15-desktop, docs/sync-protocol-v1.md §8.3).
// Enforces isolated TailscalePolicy (100.64.0.0/10, fd7a:115c:a1e0::/48, https://*.ts.net, or Mode A 127.0.0.1 loopback)
// with full mutual Ed25519/X25519 session authentication and GSOP1 E2EE layered on top of Tailscale WireGuard.

import { DirectHttpSyncClient, type DirectHttpTransportOptions } from './LanTransport'

export interface TailscaleTransportOptions extends DirectHttpTransportOptions {
  /** Only true when talking directly to a local Mode A `127.0.0.1:<port>` Serve backend in local tests/healthchecks. */
  allowServeLoopback?: boolean
}

export class TailscaleTransport extends DirectHttpSyncClient {
  constructor(options: TailscaleTransportOptions) {
    super('tailscale', 'TailscalePolicy', {
      ...options,
      policyValidationOptions: {
        ...options.policyValidationOptions,
        allowServeLoopback: options.allowServeLoopback
      }
    })
  }
}
