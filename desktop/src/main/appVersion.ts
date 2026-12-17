// The build and the packaged executable share one version source.
import packageInfo from '../../package.json'

export const APP_VERSION = packageInfo.version
export const APP_USER_AGENT = `Gildstep/${APP_VERSION}`
export const PROJECT_USER_AGENT = `${APP_USER_AGENT} (+https://github.com/suirinx/gildstep)`
export const SEC_EDGAR_USER_AGENT = `${APP_USER_AGENT} (contact@gildstep.local)`
