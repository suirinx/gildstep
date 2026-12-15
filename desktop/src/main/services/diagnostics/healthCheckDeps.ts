import type { DbHealthStatus, ProfileId } from '../../../shared/types/domain'
import type { SqliteEngine } from '../../db/engine'
import { listBackups } from '../../db/backup'
import type { DomainRepositories } from '../../db/repositories'
import type { HealthCenterServiceDeps } from './healthCenterService'

export type { DbHealthStatus }

export interface FolioStoragePathsLike {
  autoBackupsDir: string
  preMigrationBackupsDir: string
  manualBackupsDir?: string
}

export function buildHealthCenterDeps(input: {
  getEngine: () => SqliteEngine | null
  getRepos: () => DomainRepositories | null
  storagePaths: FolioStoragePathsLike
  getActiveProfile: () => ProfileId
  getDbHealth: () => DbHealthStatus | null
  getPendingSyncConflictCount?: () => number
  nowProvider?: () => Date
}): HealthCenterServiceDeps {
  return {
    getEngine: input.getEngine,
    getRepos: input.getRepos,
    getDbHealth: input.getDbHealth,
    getStoragePaths: () => input.storagePaths,
    getLatestBackupCreatedAt: () => {
      try {
        const list = listBackups(
          input.storagePaths as Parameters<typeof listBackups>[0],
          input.getActiveProfile()
        )
        return list.length > 0 ? list[0].createdAt : null
      } catch {
        return null
      }
    },
    getPendingSyncConflictCount: input.getPendingSyncConflictCount,
    nowProvider: input.nowProvider
  }
}
