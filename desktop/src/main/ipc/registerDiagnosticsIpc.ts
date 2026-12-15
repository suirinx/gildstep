// Modular IPC Registrar for Unified Data & Portfolio Health Center (v1.9.5).

import type { HealthCenterSummary } from '../../shared/types/domain'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import { healthIssueIdSchema } from '../../shared/schemas/ipc'
import type { HealthCenterService } from '../services/diagnostics/healthCenterService'
import type { IpcRegisterFn } from './registerIpc'

export interface RegisterDiagnosticsIpcDeps {
  register: IpcRegisterFn
  healthCenterService: HealthCenterService
}

export function registerDiagnosticsIpcHandlers(deps: RegisterDiagnosticsIpcDeps): void {
  const { register, healthCenterService } = deps

  register(
    IPC_CHANNELS.DIAGNOSTICS_GET_HEALTH_CENTER,
    { allowWhenDbUnhealthy: true },
    (): HealthCenterSummary => healthCenterService.getHealthCenter()
  )

  register(
    IPC_CHANNELS.DIAGNOSTICS_DISMISS_HEALTH_ISSUE,
    { mutatesDb: true },
    (payload): HealthCenterSummary => {
      const parsed = healthIssueIdSchema.parse(payload)
      return healthCenterService.dismissHealthIssue(parsed.issueId)
    }
  )

  register(
    IPC_CHANNELS.DIAGNOSTICS_RESTORE_HEALTH_ISSUE,
    { mutatesDb: true },
    (payload): HealthCenterSummary => {
      const parsed = healthIssueIdSchema.parse(payload)
      return healthCenterService.restoreHealthIssue(parsed.issueId)
    }
  )
}
