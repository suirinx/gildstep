import { tShared } from '../../../shared/i18n/core'
import { getAppLocale } from '../../../shared/i18n/locale'
import type { AppLocale } from '../../../shared/i18n/types'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  EmergencyKitExportResult,
  EmergencyKitStructure
} from '../../../shared/types/domain'
import type { VerifyEmergencyKitResult } from '../../../shared/types/ipc'
import {
  containsEmergencyKitSecret,
  renderEmergencyKitHtmlBody,
  renderEmergencyKitMarkdown
} from '../../../shared/engine/emergencyKit'

export const EMERGENCY_KIT_AAD = 'Gildstep-EmergencyKit-v1' as const
export const EMERGENCY_KIT_DEFAULT_ITERATIONS = 600_000
export const EMERGENCY_KIT_MAX_ITERATIONS = 2_000_000
export const EMERGENCY_KIT_MIN_PASSPHRASE_LENGTH = 8

export interface EncryptedEmergencyKitEnvelope {
  version: 1
  kdf: 'PBKDF2-SHA256'
  iterations: number
  saltB64: string
  ivB64: string
  aad: typeof EMERGENCY_KIT_AAD
  tagB64: string
  ciphertextB64: string
}

interface EmergencyKitPlainPayload {
  structure: EmergencyKitStructure
  markdown: string
  htmlBody: string
}

export interface EmergencyKitServiceOptions {
  kdfIterations?: number
  nowProvider?: () => Date
}

export class EmergencyKitError extends Error {
  public readonly code: 'VALIDATION_ERROR' | 'INVALID_PASSPHRASE' | 'CORRUPTED_KIT' | 'IO_ERROR'

  constructor(
    code: 'VALIDATION_ERROR' | 'INVALID_PASSPHRASE' | 'CORRUPTED_KIT' | 'IO_ERROR',
    message: string,
    cause?: unknown
  ) {
    super(message)
    this.name = 'EmergencyKitError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

// The bilingual v1 wrapper (including its public labels) is part of the file format.
// Preserve it for existing kits when introducing a future template revision.
function buildSelfDecryptingHtmlDocument(envelope: EncryptedEmergencyKitEnvelope, locale: AppLocale): string {
  // Strictly ZERO plaintext user data anywhere in this template; ONLY the authenticated ciphertext envelope!
  const safeEnvelopeJson = JSON.stringify(envelope).replace(/</g, '\\u003c')
  const label = (key: string): string =>
    tShared(locale, 'backend:' + key).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  const scriptLabel = (key: string): string =>
    JSON.stringify(tShared(locale, 'backend:' + key)).replace(/</g, '\\u003c')
  return `<!DOCTYPE html>
<html lang="${locale === 'en' ? 'en' : 'zh-CN'}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<title>${label('kitPageTitle')}</title>
<style>
  :root { color-scheme: light; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 32px 16px; line-height: 1.6; }
  .shell { max-width: 880px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px 32px; box-shadow: 0 2px 12px rgba(15,23,42,0.05); }
  h1 { font-size: 22px; margin: 0 0 8px; }
  h2 { font-size: 16px; margin: 24px 0 10px; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
  .subtitle { color: #475569; font-size: 13px; margin: 0 0 20px; }
  .notice { background: #f1f5f9; border-left: 3px solid #2563eb; padding: 10px 14px; font-size: 13px; color: #334155; border-radius: 4px; margin: 14px 0; }
  .unlock-box { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-top: 16px; }
  input[type="password"] { flex: 1; min-width: 240px; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 14px; }
  button { background: #0f172a; color: #fff; border: none; border-radius: 8px; padding: 10px 18px; font-size: 14px; cursor: pointer; }
  button:hover { background: #1e293b; }
  button.secondary { background: #e2e8f0; color: #0f172a; }
  .error { color: #b91c1c; font-size: 13px; margin-top: 10px; min-height: 20px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 13px; }
  th, td { border: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; }
  th { background: #f8fafc; font-weight: 600; }
  .toolbar { display: flex; justify-content: flex-end; gap: 8px; margin-bottom: 16px; }
  .hidden { display: none; }
  footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid #e2e8f0; color: #64748b; font-size: 12px; }
  @media print { body { background: #fff; padding: 0; } .shell { border: none; box-shadow: none; } .no-print { display: none !important; } }
</style>
</head>
<body>
<div class="shell">
  <section id="fv-locked-panel" class="no-print">
    <h1>${label('kitHeading')}</h1>
    <p class="subtitle">${label('kitOffline')}</p>
    <div class="notice">${label('kitPublicNotice')}</div>
    <div class="unlock-box">
      <input id="fv-passphrase" type="password" placeholder="${label('kitEnter')}" autocomplete="off" />
      <button id="fv-unlock-btn" type="button">${label('kitOpen')}</button>
    </div>
    <div id="fv-error" class="error" role="alert"></div>
  </section>

  <section id="fv-content-panel" class="hidden">
    <div class="toolbar no-print">
      <button id="fv-print-btn" type="button">${label('kitPrint')}</button>
      <button id="fv-relock-btn" type="button" class="secondary">${label('kitRelock')}</button>
    </div>
    <div id="fv-rendered-body"></div>
  </section>
</div>

<script id="fv-emergency-envelope" type="application/json">${safeEnvelopeJson}</script>
<script>
(function () {
  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  async function decryptEnvelope(passphrase) {
    var raw = document.getElementById('fv-emergency-envelope').textContent;
    var env = JSON.parse(raw);
    var enc = new TextEncoder();
    var baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    var aesKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: b64ToBytes(env.saltB64), iterations: env.iterations, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    var ct = b64ToBytes(env.ciphertextB64);
    var tag = b64ToBytes(env.tagB64);
    var combined = new Uint8Array(ct.length + tag.length);
    combined.set(ct, 0);
    combined.set(tag, ct.length);
    var plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(env.ivB64), additionalData: enc.encode(env.aad), tagLength: 128 },
      aesKey,
      combined
    );
    return JSON.parse(new TextDecoder('utf-8').decode(plainBuf));
  }
  var passEl = document.getElementById('fv-passphrase');
  var errEl = document.getElementById('fv-error');
  var unlockBtn = document.getElementById('fv-unlock-btn');
  var lockedPanel = document.getElementById('fv-locked-panel');
  var contentPanel = document.getElementById('fv-content-panel');
  var bodyEl = document.getElementById('fv-rendered-body');

  async function doUnlock() {
    errEl.textContent = '';
    var p = passEl.value || '';
    if (p.length < 8) {
      errEl.textContent = ${scriptLabel('kitShort')};
      return;
    }
    unlockBtn.disabled = true;
    unlockBtn.textContent = ${scriptLabel('kitDecrypting')};
    try {
      var payload = await decryptEnvelope(p);
      passEl.value = '';
      bodyEl.innerHTML = payload.htmlBody || '';
      lockedPanel.classList.add('hidden');
      contentPanel.classList.remove('hidden');
    } catch (_e) {
      errEl.textContent = ${scriptLabel('kitFailed')};
    } finally {
      unlockBtn.disabled = false;
      unlockBtn.textContent = ${scriptLabel('kitOpen')};
    }
  }
  unlockBtn.addEventListener('click', doUnlock);
  passEl.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') doUnlock(); });
  document.getElementById('fv-print-btn').addEventListener('click', function () { window.print(); });
  document.getElementById('fv-relock-btn').addEventListener('click', function () {
    bodyEl.innerHTML = '';
    contentPanel.classList.add('hidden');
    lockedPanel.classList.remove('hidden');
  });
})();
</script>
</body>
</html>
`
}

export function extractEnvelopeFromEmergencyHtml(htmlContent: string): EncryptedEmergencyKitEnvelope {
  const match = htmlContent.match(
    /<script\s+id=["']fv-emergency-envelope["']\s+type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/i
  )
  if (!match || !match[1]) {
    throw new EmergencyKitError('CORRUPTED_KIT', 'Missing encrypted emergency kit envelope in HTML file')
  }

  let parsed: Partial<EncryptedEmergencyKitEnvelope>
  try {
    parsed = JSON.parse(match[1].trim()) as Partial<EncryptedEmergencyKitEnvelope>
  } catch (err) {
    throw new EmergencyKitError('CORRUPTED_KIT', 'Malformed JSON envelope in emergency kit file', err)
  }

  if (
    !parsed ||
    Object.keys(parsed).length !== 8 ||
    parsed.version !== 1 ||
    parsed.kdf !== 'PBKDF2-SHA256' ||
    typeof parsed.iterations !== 'number' ||
    !Number.isInteger(parsed.iterations) ||
    parsed.iterations < 10_000 ||
    parsed.iterations > EMERGENCY_KIT_MAX_ITERATIONS ||
    parsed.aad !== EMERGENCY_KIT_AAD ||
    typeof parsed.saltB64 !== 'string' ||
    typeof parsed.ivB64 !== 'string' ||
    typeof parsed.tagB64 !== 'string' ||
    typeof parsed.ciphertextB64 !== 'string'
  ) {
    throw new EmergencyKitError('CORRUPTED_KIT', 'Invalid or unsupported emergency kit envelope fields')
  }

  return parsed as EncryptedEmergencyKitEnvelope
}

/**
 * Self-Decrypting AES-256-GCM Personal Emergency Kit Service.
 * ZERO plaintext ever touches disk: encryption happens in memory and ONLY the ciphertext-embedded
 * offline `.html` is written atomically via `<target>.tmp.<rand>` + `fsync` + `rename`.
 */
export class EmergencyKitService {
  private readonly kdfIterations: number

  constructor(options: EmergencyKitServiceOptions = {}) {
    const iters = options.kdfIterations ?? EMERGENCY_KIT_DEFAULT_ITERATIONS
    if (!Number.isInteger(iters) || iters < 10_000 || iters > EMERGENCY_KIT_MAX_ITERATIONS) {
      throw new EmergencyKitError(
        'VALIDATION_ERROR',
        `Invalid PBKDF2 iterations: ${iters}`
      )
    }
    this.kdfIterations = iters
  }

  public async exportEncryptedKit(
    structure: EmergencyKitStructure,
    passphrase: string,
    targetFilePath: string,
    locale: AppLocale = getAppLocale()
  ): Promise<EmergencyKitExportResult> {
    if (typeof passphrase !== 'string' || passphrase.length < EMERGENCY_KIT_MIN_PASSPHRASE_LENGTH) {
      throw new EmergencyKitError(
        'VALIDATION_ERROR',
        `Emergency kit passphrase must be at least ${EMERGENCY_KIT_MIN_PASSPHRASE_LENGTH} characters`
      )
    }

    // Check the final inventory too, including labels read from the ledger.
    if (containsEmergencyKitSecret(structure, passphrase)) {
      throw new EmergencyKitError('VALIDATION_ERROR', tShared(locale, 'backend:kitSensitiveInput'))
    }

    const payload: EmergencyKitPlainPayload = {
      structure,
      markdown: renderEmergencyKitMarkdown(structure, locale),
      htmlBody: renderEmergencyKitHtmlBody(structure, locale)
    }
    const plainBytes = Buffer.from(JSON.stringify(payload), 'utf8')
    const salt = crypto.randomBytes(16)
    const iv = crypto.randomBytes(12)
    const aadBytes = Buffer.from(EMERGENCY_KIT_AAD, 'utf8')

    let key: Buffer | null = null
    let htmlBytes: Buffer
    try {
      key = crypto.pbkdf2Sync(passphrase, salt, this.kdfIterations, 32, 'sha256')
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(aadBytes)
      const ciphertext = Buffer.concat([cipher.update(plainBytes), cipher.final()])
      const tag = cipher.getAuthTag()

      const envelope: EncryptedEmergencyKitEnvelope = {
        version: 1,
        kdf: 'PBKDF2-SHA256',
        iterations: this.kdfIterations,
        saltB64: salt.toString('base64'),
        ivB64: iv.toString('base64'),
        aad: EMERGENCY_KIT_AAD,
        tagB64: tag.toString('base64'),
        ciphertextB64: ciphertext.toString('base64')
      }

      const htmlDoc = buildSelfDecryptingHtmlDocument(envelope, locale)
      htmlBytes = Buffer.from(htmlDoc, 'utf8')
    } finally {
      if (key) key.fill(0)
      plainBytes.fill(0)
    }

    const resolvedTarget = path.resolve(targetFilePath)
    fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true })
    const tmpPath = `${resolvedTarget}.tmp.${crypto.randomUUID()}`

    try {
      fs.writeFileSync(tmpPath, htmlBytes)
      const fd = fs.openSync(tmpPath, 'r+')
      try {
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmpPath, resolvedTarget)
    } catch (err) {
      throw new EmergencyKitError(
        'IO_ERROR',
        `Failed to write encrypted emergency kit: ${err instanceof Error ? err.message : String(err)}`,
        err
      )
    } finally {
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath)
        } catch {
          // ignore
        }
      }
    }

    const sha256Hex = crypto.createHash('sha256').update(htmlBytes).digest('hex')
    return {
      filePath: resolvedTarget,
      format: 'encrypted_html',
      sha256Hex,
      accountCount: structure.accounts.length,
      holdingCount: structure.majorHoldings.length,
      cardCount: structure.creditCards.length
    }
  }

  public async verifyEncryptedKit(
    filePath: string,
    passphrase: string,
    locale: AppLocale = getAppLocale()
  ): Promise<VerifyEmergencyKitResult> {
    const resolved = path.resolve(filePath)
    if (!fs.existsSync(resolved)) {
      return {
        valid: false,
        sha256Hex: null,
        generatedAt: null,
        ownerDisplayName: null,
        accountCount: 0,
        holdingCount: 0,
        cardCount: 0,
        message: tShared(locale, 'backend:kitNotFound')
      }
    }

    const rawBytes = fs.readFileSync(resolved)
    const sha256Hex = crypto.createHash('sha256').update(rawBytes).digest('hex')

    let envelope: EncryptedEmergencyKitEnvelope
    let fileLocale: AppLocale
    try {
      const html = rawBytes.toString('utf8')
      envelope = extractEnvelopeFromEmergencyHtml(html)
      // GCM authenticates the payload, not the surrounding HTML. Rebuild the
      // trusted wrapper without running code or trusting a hash from the file.
      fileLocale = html.includes('<html lang="en">') ? 'en' : 'zh-CN'
      const expectedHtml = buildSelfDecryptingHtmlDocument(envelope, fileLocale)
      if (!rawBytes.equals(Buffer.from(expectedHtml, 'utf8'))) {
        throw new EmergencyKitError('CORRUPTED_KIT', 'Unexpected emergency kit HTML template')
      }
    } catch {
      return {
        valid: false,
        sha256Hex,
        generatedAt: null,
        ownerDisplayName: null,
        accountCount: 0,
        holdingCount: 0,
        cardCount: 0,
        message: tShared(locale, 'backend:kitCorrupt')
      }
    }

    const salt = Buffer.from(envelope.saltB64, 'base64')
    const iv = Buffer.from(envelope.ivB64, 'base64')
    const tag = Buffer.from(envelope.tagB64, 'base64')
    const ciphertext = Buffer.from(envelope.ciphertextB64, 'base64')
    // Node accepts malformed Base64 that the offline browser's atob can reject.
    if (
      salt.length !== 16 || iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0 ||
      salt.toString('base64') !== envelope.saltB64 ||
      iv.toString('base64') !== envelope.ivB64 ||
      tag.toString('base64') !== envelope.tagB64 ||
      ciphertext.toString('base64') !== envelope.ciphertextB64
    ) {
      return {
        valid: false,
        sha256Hex,
        generatedAt: null,
        ownerDisplayName: null,
        accountCount: 0,
        holdingCount: 0,
        cardCount: 0,
        message: tShared(locale, 'backend:kitParameters')
      }
    }

    let key: Buffer | null = null
    try {
      key = crypto.pbkdf2Sync(passphrase, salt, envelope.iterations, 32, 'sha256')
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAAD(Buffer.from(envelope.aad, 'utf8'))
      decipher.setAuthTag(tag)
      const plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()])
      let parsed: Partial<EmergencyKitPlainPayload>
      try {
        parsed = JSON.parse(plainBuf.toString('utf8')) as Partial<EmergencyKitPlainPayload>
      } finally {
        plainBuf.fill(0)
      }

      const structure = parsed.structure
      if (
        !structure || structure.schemaVersion !== 1 ||
        !Array.isArray(structure.accounts) || !Array.isArray(structure.majorHoldings) ||
        !Array.isArray(structure.creditCards) || !Array.isArray(structure.recurringObligations) ||
        !Array.isArray(structure.contacts) ||
        parsed.htmlBody !== renderEmergencyKitHtmlBody(structure, fileLocale)
      ) {
        return {
          valid: false,
          sha256Hex,
          generatedAt: null,
          ownerDisplayName: null,
          accountCount: 0,
          holdingCount: 0,
          cardCount: 0,
          message: tShared(locale, 'backend:kitStructure')
        }
      }

      return {
        valid: true,
        sha256Hex,
        generatedAt: structure.generatedAt,
        ownerDisplayName: structure.ownerDisplayName,
        accountCount: structure.accounts.length,
        holdingCount: structure.majorHoldings.length,
        cardCount: structure.creditCards.length,
        message: tShared(locale, 'backend:kitVerified')
      }
    } catch {
      return {
        valid: false,
        sha256Hex,
        generatedAt: null,
        ownerDisplayName: null,
        accountCount: 0,
        holdingCount: 0,
        cardCount: 0,
        message: tShared(locale, 'backend:kitTampered')
      }
    } finally {
      if (key) key.fill(0)
    }
  }
}
