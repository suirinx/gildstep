// Lightweight main-process ProxyConfigStore so lazily-materialized services
// (Sync, Broker, Intel, OCR, AI Provider, Catalyst) always inherit the latest
// fail-closed proxy configuration without forcing eager instantiation on cold boot.

import { DEFAULT_APP_SETTINGS, type ProxyConfig } from '../../shared/types/domain'

export interface ProxyAwareService {
  readonly name: string
  updateProxyConfig(proxy: ProxyConfig): Promise<void>
  setProxyOutageBlocked?(blocked: boolean): void
}

export class ProxyConfigStore {
  private currentProxy: ProxyConfig
  private outageBlocked = false
  private readonly targets = new Map<string, ProxyAwareService>()

  constructor(initialProxy: ProxyConfig = DEFAULT_APP_SETTINGS.proxy) {
    this.currentProxy = { ...initialProxy }
  }

  public getProxyConfig(): ProxyConfig {
    return { ...this.currentProxy }
  }

  public isOutageBlocked(): boolean {
    return this.outageBlocked
  }

  public markOutageBlocked(blocked: boolean): void {
    this.outageBlocked = blocked
    for (const target of this.targets.values()) {
      target.setProxyOutageBlocked?.(blocked)
    }
  }

  public registerTarget(target: ProxyAwareService): void {
    this.targets.set(target.name, target)
  }

  public unregisterTarget(name: string): void {
    this.targets.delete(name)
  }

  public async applyToNewTarget(target: ProxyAwareService): Promise<void> {
    this.targets.set(target.name, target)
    if (this.outageBlocked) {
      target.setProxyOutageBlocked?.(true)
      const failClosedProxy: ProxyConfig = { mode: 'custom', protocol: 'http', host: '', port: 0 }
      await target.updateProxyConfig(failClosedProxy).catch(() => undefined)
      return
    }
    target.setProxyOutageBlocked?.(false)
    await target.updateProxyConfig(this.currentProxy)
  }

  public async applyAll(proxy: ProxyConfig): Promise<{ ok: boolean; failedTargets: string[] }> {
    this.currentProxy = { ...proxy }
    const entries = Array.from(this.targets.values())
    const results = await Promise.allSettled(entries.map((t) => t.updateProxyConfig(this.currentProxy)))
    const failedTargets: string[] = []
    for (let i = 0; i < results.length; i += 1) {
      if (results[i].status === 'rejected') {
        failedTargets.push(entries[i].name)
      }
    }
    if (failedTargets.length === 0) {
      this.outageBlocked = false
      for (const t of entries) {
        t.setProxyOutageBlocked?.(false)
      }
      return { ok: true, failedTargets: [] }
    }

    // Fail-closed across all registered targets so mixed proxy state can never occur
    this.outageBlocked = true
    const failClosedProxy: ProxyConfig = { mode: 'custom', protocol: 'http', host: '', port: 0 }
    for (const t of entries) {
      t.setProxyOutageBlocked?.(true)
    }
    await Promise.allSettled(entries.map((t) => t.updateProxyConfig(failClosedProxy)))
    return { ok: false, failedTargets }
  }
}
