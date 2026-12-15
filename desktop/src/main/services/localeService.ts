import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { normalizeLocale, resolveLocalePreference } from '../../shared/i18n/locale'
import type { AppLocale, LocalePreference, LocaleState } from '../../shared/i18n/types'

function isPreference(value: unknown): value is LocalePreference {
  return value === 'system' || value === 'en' || value === 'zh-CN'
}

interface LocaleServiceOptions {
  userDataDir: string
  systemLocale: string
  override?: string
}

/** Device-local shell preference. Never attach it to a ledger, export or sync manifest. */
export class LocaleService {
  private readonly configPath: string
  private readonly system: AppLocale
  private readonly override?: AppLocale
  private preference: LocalePreference

  constructor({ userDataDir, systemLocale, override = process.env.GILDSTEP_LOCALE }: LocaleServiceOptions) {
    this.configPath = path.join(userDataDir, 'locale-config.json')
    this.system = normalizeLocale(systemLocale)
    this.override = override === 'en' || override === 'zh-CN' ? override : undefined
    this.preference = fs.existsSync(path.join(userDataDir, 'data', 'gildstep.db')) ? 'zh-CN' : 'system'
    if (fs.existsSync(this.configPath)) {
      try {
        const config = JSON.parse(fs.readFileSync(this.configPath, 'utf8'))
        if (isPreference(config?.preference)) this.preference = config.preference
      } catch {
        // Even a damaged preference file must never block the recovery screen.
      }
    } else if (!this.override) {
      // Persist 'system' before a new user creates their first real ledger.
      try {
        this.persist(this.preference)
      } catch {
        // The preference is still usable for a read-only session.
      }
    }
  }

  getLocale(): LocaleState {
    return {
      preference: this.preference,
      resolvedLocale: this.override ?? resolveLocalePreference(this.preference, this.system),
      systemLocale: this.system
    }
  }

  setLocale(preference: LocalePreference): LocaleState {
    if (!isPreference(preference)) throw new TypeError('Invalid language preference')
    if (!this.override) {
      this.persist(preference)
      this.preference = preference
    }
    return this.getLocale()
  }

  private persist(preference: LocalePreference): void {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true })
    const tmp = this.configPath + '.' + randomUUID() + '.tmp'
    try {
      fs.writeFileSync(tmp, JSON.stringify({ preference }) + '\n', { flag: 'wx', mode: 0o600 })
      fs.renameSync(tmp, this.configPath)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  }
}
