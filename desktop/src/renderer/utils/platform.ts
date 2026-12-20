// Platform detection and OS-appropriate keyboard shortcut labels (Windows/Linux vs macOS).

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  const platform = (navigator.platform || navigator.userAgent || '').toLowerCase()
  return platform.includes('mac') || platform.includes('darwin')
}

export function primaryModifierLabel(): 'Cmd' | 'Ctrl' {
  return isMacPlatform() ? 'Cmd' : 'Ctrl'
}

export function formatShortcutLabel(key: string): string {
  return `${primaryModifierLabel()}+${key}`
}
