// Read-only Local Cloud Drive Auto-Detector for one-click FolderTransport / Snapshot Sync setup
// (docs/V1_4_CONTRACT.md Section E.3 + #382 Google Drive / OneDrive / iCloud Drive File Sync).
// Zero OAuth tokens, zero network calls.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SYNC_SNAPSHOT_FILENAME = 'gildstep-sync-snapshot.gsenc' as const

export type DetectedCloudProviderId = 'google_drive' | 'onedrive' | 'icloud' | 'dropbox'

export interface DetectedCloudFolder {
  provider: DetectedCloudProviderId
  label: string
  rootPath: string
  suggestedSyncPath: string
  suggestedSnapshotFilePath: string
  syncFolderExists: boolean
  snapshotFileExists: boolean
}

export interface DetectCloudFoldersOptions {
  platform?: NodeJS.Platform
  env?: Readonly<Record<string, string | undefined>>
  homeDir?: string
  fsOps?: {
    existsSync: (p: string) => boolean
    statSync: (p: string) => { isDirectory: () => boolean }
    readdirSync: (p: string) => string[]
    readFileSync: (p: string, enc: BufferEncoding) => string
  }
}

function isExistingDir(
  dirPath: string,
  fsOps: NonNullable<DetectCloudFoldersOptions['fsOps']>
): boolean {
  try {
    return fsOps.existsSync(dirPath) && fsOps.statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

function isExistingFile(
  filePath: string,
  fsOps: NonNullable<DetectCloudFoldersOptions['fsOps']>
): boolean {
  try {
    return fsOps.existsSync(filePath) && !fsOps.statSync(filePath).isDirectory()
  } catch {
    return false
  }
}

function parseDropboxInfoJson(
  infoPath: string,
  fsOps: NonNullable<DetectCloudFoldersOptions['fsOps']>
): string[] {
  try {
    if (!fsOps.existsSync(infoPath)) return []
    const parsed = JSON.parse(fsOps.readFileSync(infoPath, 'utf8')) as Record<string, unknown>
    const out: string[] = []
    for (const key of ['personal', 'business']) {
      const entry = parsed[key]
      if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).path === 'string') {
        const p = ((entry as Record<string, unknown>).path as string).trim()
        if (p) out.push(p)
      }
    }
    return out
  } catch {
    return []
  }
}

export function detectLocalCloudFolders(
  options: DetectCloudFoldersOptions = {}
): DetectedCloudFolder[] {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const fsOps = options.fsOps ?? {
    existsSync: (p) => fs.existsSync(p),
    statSync: (p) => fs.statSync(p),
    readdirSync: (p) => fs.readdirSync(p),
    readFileSync: (p, enc) => fs.readFileSync(p, enc)
  }

  const pathJoin = platform === 'win32' ? path.win32.join : path.posix.join
  const normalizeKey = (p: string): string =>
    platform === 'win32'
      ? path.win32.normalize(p).replace(/[\\]+$/, '').toLowerCase()
      : path.posix.normalize(p).replace(/\/+$/, '')

  const seen = new Set<string>()
  const results: DetectedCloudFolder[] = []

  const tryAdd = (provider: DetectedCloudProviderId, label: string, candidateRoot: string | undefined): void => {
    if (!candidateRoot || candidateRoot.trim().length === 0) return
    const trimmed = candidateRoot.trim()
    const key = normalizeKey(trimmed)
    if (seen.has(key)) return
    if (!isExistingDir(trimmed, fsOps)) return
    seen.add(key)
    const suggestedSyncPath = pathJoin(trimmed, 'GildstepSync')
    const suggestedSnapshotFilePath = pathJoin(suggestedSyncPath, SYNC_SNAPSHOT_FILENAME)
    results.push({
      provider,
      label,
      rootPath: trimmed,
      suggestedSyncPath,
      suggestedSnapshotFilePath,
      syncFolderExists: isExistingDir(suggestedSyncPath, fsOps),
      snapshotFileExists: isExistingFile(suggestedSnapshotFilePath, fsOps)
    })
  }

  if (platform === 'win32') {
    // Google Drive (Desktop virtual drive G:\My Drive + local mirror paths)
    tryAdd('google_drive', 'Google Drive (My Drive)', 'G:\\My Drive')
    tryAdd('google_drive', 'Google Drive (我的云端硬盘)', 'G:\\我的云端硬盘')
    tryAdd('google_drive', 'Google Drive (My Drive)', 'H:\\My Drive')
    tryAdd('google_drive', 'Google Drive', pathJoin(homeDir, 'Google Drive'))
    tryAdd('google_drive', 'Google Drive (My Drive)', pathJoin(homeDir, 'My Drive'))

    // OneDrive
    tryAdd('onedrive', 'OneDrive (Commercial)', env.OneDriveCommercial)
    tryAdd('onedrive', 'OneDrive (Personal)', env.OneDriveConsumer)
    tryAdd('onedrive', 'OneDrive', env.OneDrive)
    tryAdd('onedrive', 'OneDrive', pathJoin(homeDir, 'OneDrive'))

    // iCloud Drive
    tryAdd('icloud', 'iCloud Drive', pathJoin(homeDir, 'iCloudDrive'))
    tryAdd(
      'icloud',
      'iCloud Drive',
      pathJoin(homeDir, 'Apple', 'Mobile Documents', 'com~apple~CloudDocs')
    )

    // Dropbox
    if (env.LOCALAPPDATA) {
      for (const p of parseDropboxInfoJson(pathJoin(env.LOCALAPPDATA, 'Dropbox', 'info.json'), fsOps)) {
        tryAdd('dropbox', 'Dropbox', p)
      }
    }
    if (env.APPDATA) {
      for (const p of parseDropboxInfoJson(pathJoin(env.APPDATA, 'Dropbox', 'info.json'), fsOps)) {
        tryAdd('dropbox', 'Dropbox', p)
      }
    }
    tryAdd('dropbox', 'Dropbox', pathJoin(homeDir, 'Dropbox'))
  } else if (platform === 'darwin') {
    const cloudStorageDir = pathJoin(homeDir, 'Library', 'CloudStorage')
    if (isExistingDir(cloudStorageDir, fsOps)) {
      try {
        const entries = fsOps.readdirSync(cloudStorageDir)
        // Google Drive (File Provider: ~/Library/CloudStorage/GoogleDrive-*/My Drive)
        for (const entry of entries) {
          if (entry.startsWith('GoogleDrive-')) {
            const gdBase = pathJoin(cloudStorageDir, entry)
            const myDrive = pathJoin(gdBase, 'My Drive')
            if (isExistingDir(myDrive, fsOps)) {
              tryAdd('google_drive', `Google Drive (${entry.slice('GoogleDrive-'.length)})`, myDrive)
            } else {
              tryAdd('google_drive', entry, gdBase)
            }
          }
        }
        // OneDrive (File Provider: ~/Library/CloudStorage/OneDrive-*)
        for (const entry of entries) {
          if (entry.startsWith('OneDrive-')) {
            tryAdd('onedrive', entry, pathJoin(cloudStorageDir, entry))
          }
        }
      } catch {
        // Non-fatal
      }
    }
    tryAdd('google_drive', 'Google Drive', pathJoin(homeDir, 'Google Drive'))
    tryAdd('onedrive', 'OneDrive', pathJoin(homeDir, 'OneDrive'))

    // iCloud Drive
    tryAdd(
      'icloud',
      'iCloud Drive',
      pathJoin(homeDir, 'Library', 'Mobile Documents', 'com~apple~CloudDocs')
    )

    // Dropbox
    tryAdd('dropbox', 'Dropbox', pathJoin(cloudStorageDir, 'Dropbox'))
    tryAdd('dropbox', 'Dropbox', pathJoin(homeDir, 'Dropbox'))
  } else {
    // Linux best-effort standard paths
    tryAdd('google_drive', 'Google Drive', pathJoin(homeDir, 'Google Drive'))
    tryAdd('dropbox', 'Dropbox', pathJoin(homeDir, 'Dropbox'))
    tryAdd('onedrive', 'OneDrive', pathJoin(homeDir, 'OneDrive'))
  }

  return results
}
