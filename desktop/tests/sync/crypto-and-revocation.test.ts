import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  KeyManager,
  KeyManagerError,
  computeActorIdFromEd25519Pub,
  computePairingSessionAndSas,
  decodeGsbackupArchive,
  decodeGsopPacket,
  deriveAdminRevocationKeyPair,
  deriveScryptKey,
  deriveSubkeys,
  ed25519FromRawSeed,
  encodeGsbackupArchive,
  encodeGsopPacket,
  issueDeviceRevocation,
  signOperationHash,
  unwrapMasterKeyWithPassphrase,
  verifyAndUnwrapEpochBundle,
  verifyOperationSignature,
  wrapMasterKeyWithPassphrase,
  x25519FromRawPrivate
} from '../../src/main/services/sync/KeyManager'
import { validateIncomingOperation } from '../../src/main/services/sync/OperationValidator'
import { canonicalJsonStringify } from '../../src/shared/engine/ledger'
import crypto from 'node:crypto'

const VECTORS_PATH = path.resolve(__dirname, '../../../docs/sync-crypto-golden-vectors.json')
const VECTORS = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8'))

describe('Task 5: Operation Log v1 Crypto (GSOP1/GSBACKUP), Key Ring & Passphrase-Authorized Revocation', () => {
  it('matches scrypt(16384,8,1,32) golden vectors byte-for-byte for ASCII and CJK passphrases', () => {
    for (const v of VECTORS.scryptKdf) {
      const derived = deriveScryptKey(v.passphrase, Buffer.from(v.saltHex, 'hex'))
      expect(derived.toString('hex'), v.id).toBe(v.expectedKeyHex)
      expect(derived.toString('base64'), v.id).toBe(v.expectedKeyBase64)
    }
  })

  it('matches HKDF-SHA256 4 subkeys and passphrase master-key envelope vectors byte-for-byte', () => {
    const ledgerId = VECTORS.hkdfSubkeys.ledgerIdHex
    for (const ep of [VECTORS.hkdfSubkeys.epoch1, VECTORS.hkdfSubkeys.epoch2]) {
      const subkeys = deriveSubkeys(Buffer.from(ep.vaultMasterKeyHex, 'hex'), ledgerId)
      expect(subkeys.opEncKey.toString('hex')).toBe(ep.opEncKeyHex)
      expect(subkeys.checkpointEncKey.toString('hex')).toBe(ep.checkpointEncKeyHex)
      expect(subkeys.backupEncKey.toString('hex')).toBe(ep.backupEncKeyHex)
      expect(subkeys.deviceMgmtSubkey.toString('hex')).toBe(ep.deviceMgmtSubkeyHex)
    }

    const envVec = VECTORS.passphraseMasterKeyEnvelopeEpoch1
    const wrapped = wrapMasterKeyWithPassphrase(
      Buffer.from(envVec.vaultMasterKeyHex, 'hex'),
      envVec.passphrase,
      envVec.ledgerIdHex,
      envVec.keyEpoch,
      {
        salt: Buffer.from(envVec.envelope.saltHex, 'hex'),
        iv: Buffer.from(envVec.envelope.ivHex, 'hex')
      }
    )
    expect(wrapped.ciphertextWithTagBase64).toBe(envVec.envelope.ciphertextWithTagBase64)

    const unwrapped = unwrapMasterKeyWithPassphrase(
      wrapped,
      envVec.passphrase,
      envVec.ledgerIdHex,
      envVec.keyEpoch
    )
    expect(unwrapped.toString('hex')).toBe(envVec.vaultMasterKeyHex)
  })

  it('matches Ed25519 operation hash, signature, GSOP1 op_batch/checkpoint frames, and GSBACKUP archive byte-for-byte', () => {
    const ledgerId = VECTORS.hkdfSubkeys.ledgerIdHex
    const keyRing = new KeyManager(ledgerId)
    keyRing.setMasterKey(1, Buffer.from(VECTORS.hkdfSubkeys.epoch1.vaultMasterKeyHex, 'hex'), true)

    // Ed25519 op hash & signature
    const desktopDev = VECTORS.devices.desktop
    const edKeys = ed25519FromRawSeed(Buffer.from(desktopDev.ed25519SeedHex, 'hex'))
    expect(edKeys.publicKeyRaw.toString('hex')).toBe(desktopDev.ed25519PublicKeyHex)
    expect(computeActorIdFromEd25519Pub(edKeys.publicKeyRaw)).toBe(desktopDev.deviceId)

    const opVec = VECTORS.operationHashAndEd25519Signature
    const canonical = canonicalJsonStringify(opVec.operationBodyWithoutHashOrSig)
    expect(canonical).toBe(opVec.canonicalJson)
    const opHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')
    expect(opHash).toBe(opVec.expectedOperationHashHex)
    const sigB64 = signOperationHash(opHash, edKeys.seedRaw)
    expect(sigB64).toBe(opVec.expectedSignatureBase64)
    expect(verifyOperationSignature(opHash, sigB64, edKeys.publicKeyRaw)).toBe(true)

    // GSOP1 op_batch epoch 1 byte-for-byte + zero plaintext business fields in header
    const gsop1Vec = VECTORS.gsop1Packets.opBatchEpoch1
    const encoded = encodeGsopPacket(
      {
        kind: 'op_batch',
        ledgerId,
        keyEpoch: 1,
        iv: Buffer.from(gsop1Vec.ivHex, 'hex'),
        compression: 'none'
      },
      Buffer.from(gsop1Vec.plaintextUtf8, 'utf8'),
      keyRing
    )
    expect(encoded.packet.toString('hex')).toBe(gsop1Vec.packetHex)
    expect(encoded.packetSha256).toBe(gsop1Vec.packetSha256)
    expect(encoded.headerJson).not.toContain('12.34')
    expect(encoded.headerJson).not.toContain('920001')
    expect(encoded.headerJson).not.toContain('BUY')

    const decoded = decodeGsopPacket(encoded.packet, keyRing)
    expect(decoded.header.keyEpoch).toBe(1)
    expect(decoded.plaintext.toString('utf8')).toBe(gsop1Vec.plaintextUtf8)

    // GSOP1 checkpoint epoch 1
    const ckptVec = VECTORS.gsop1Packets.checkpointEpoch1
    const decodedCkpt = decodeGsopPacket(Buffer.from(ckptVec.packetHex, 'hex'), keyRing)
    expect(decodedCkpt.header.kind).toBe('checkpoint')
    expect(decodedCkpt.plaintext.toString('utf8')).toBe(ckptVec.plaintextUtf8)

    // Tampered AAD MUST fail authentication
    expect(() =>
      decodeGsopPacket(Buffer.from(VECTORS.gsop1Packets.negativeTamperedAad.tamperedPacketHex, 'hex'), keyRing)
    ).toThrow(KeyManagerError)

    // GSBACKUP archive round-trip byte-for-byte
    const bkVec = VECTORS.gsbackupArchive
    const encodedBk = encodeGsbackupArchive(
      Buffer.from(bkVec.plaintextHex, 'hex'),
      bkVec.passphrase,
      {
        salt: Buffer.from(bkVec.saltHex, 'hex'),
        iv: Buffer.from(bkVec.ivHex, 'hex'),
        createdAt: bkVec.header.createdAt
      }
    )
    expect(encodedBk.frame.toString('hex')).toBe(bkVec.frameHex)
    expect(encodedBk.sha256).toBe(bkVec.frameSha256)

    const decodedBk = decodeGsbackupArchive(encodedBk.frame, bkVec.passphrase)
    expect(decodedBk.plaintext.toString('hex')).toBe(bkVec.plaintextHex)

    // Wrong passphrase on GSBACKUP MUST fail
    expect(() => decodeGsbackupArchive(encodedBk.frame, 'wrong-passphrase')).toThrow(KeyManagerError)
  })

  it('enforces passphrase-derived AdminRevocationKey, X25519 keyEpoch rotation, historical readability, and rejects forged revocations (Review Focus #2)', () => {
    const ledgerId = VECTORS.hkdfSubkeys.ledgerIdHex
    const rotVec = VECTORS.adminRevocationAndKeyEpochRotation
    const adminPair = deriveAdminRevocationKeyPair(
      rotVec.recoveryPassphrase,
      Buffer.from(rotVec.adminSaltHex, 'hex'),
      ledgerId
    )
    expect(adminPair.publicKeyRaw.toString('hex')).toBe(rotVec.adminEd25519PublicKeyHex)

    // Verify golden epoch-2 bundle on surviving Android device
    const androidOk = VECTORS.devices.androidSurviving
    const verified = verifyAndUnwrapEpochBundle(
      rotVec.epoch2BundlePayload,
      rotVec.epoch2AdminSignatureB64,
      adminPair.publicKeyRaw,
      androidOk.deviceId,
      Buffer.from(androidOk.x25519PrivateKeyHex, 'hex')
    )
    expect(verified.keyEpoch).toBe(2)
    expect(verified.revokedDeviceIds).toContain(VECTORS.devices.androidLostRevoked.deviceId)
    expect(verified.masterKey.toString('hex')).toBe(VECTORS.hkdfSubkeys.epoch2.vaultMasterKeyHex)

    // Surviving device retains epoch 1 AND adds epoch 2 -> historical epoch 1 logs remain readable!
    const survivingRing = new KeyManager(ledgerId)
    survivingRing.setMasterKey(1, Buffer.from(VECTORS.hkdfSubkeys.epoch1.vaultMasterKeyHex, 'hex'), false)
    survivingRing.setMasterKey(2, verified.masterKey, true)

    const histDec = decodeGsopPacket(
      Buffer.from(VECTORS.gsop1Packets.opBatchEpoch1.packetHex, 'hex'),
      survivingRing
    )
    expect(histDec.header.keyEpoch).toBe(1)

    const epoch2Dec = decodeGsopPacket(
      Buffer.from(VECTORS.gsop1Packets.opBatchEpoch2.packetHex, 'hex'),
      survivingRing
    )
    expect(epoch2Dec.header.keyEpoch).toBe(2)

    // Lost/revoked device (holding only epoch 1) CANNOT decrypt epoch 2 packet!
    const lostRing = new KeyManager(ledgerId)
    lostRing.setMasterKey(1, Buffer.from(VECTORS.hkdfSubkeys.epoch1.vaultMasterKeyHex, 'hex'), true)
    expect(() =>
      decodeGsopPacket(Buffer.from(VECTORS.gsop1Packets.opBatchEpoch2.packetHex, 'hex'), lostRing)
    ).toThrow(KeyManagerError)

    // Lost/revoked device attempting to unwrap epoch-2 bundle is NOT a recipient -> rejected!
    const androidLost = VECTORS.devices.androidLostRevoked
    expect(() =>
      verifyAndUnwrapEpochBundle(
        rotVec.epoch2BundlePayload,
        rotVec.epoch2AdminSignatureB64,
        adminPair.publicKeyRaw,
        androidLost.deviceId,
        Buffer.from(androidLost.x25519PrivateKeyHex, 'hex')
      )
    ).toThrow(KeyManagerError)

    // Forged counter-revocation signed by lost phone's Ed25519 key MUST be rejected!
    const forged = rotVec.negativeForgedCounterRevocation
    expect(() =>
      verifyAndUnwrapEpochBundle(
        forged.forgedPayload,
        forged.forgedSignatureB64,
        adminPair.publicKeyRaw,
        VECTORS.devices.desktop.deviceId,
        Buffer.from(VECTORS.devices.desktop.x25519PrivateKeyHex, 'hex')
      )
    ).toThrowError(expect.objectContaining({ code: 'INVALID_ADMIN_SIGNATURE' }))

    // Live issueDeviceRevocation round-trip producing epoch 3
    const issued = issueDeviceRevocation({
      passphrase: rotVec.recoveryPassphrase,
      adminSalt: Buffer.from(rotVec.adminSaltHex, 'hex'),
      pinnedAdminPublicKeyRaw: adminPair.publicKeyRaw,
      ledgerIdHex: ledgerId,
      currentKeyEpoch: 2,
      revokedDeviceIds: [androidLost.deviceId],
      survivingDevices: [
        {
          deviceId: VECTORS.devices.desktop.deviceId,
          x25519PublicKeyRaw: Buffer.from(VECTORS.devices.desktop.x25519PublicKeyHex, 'hex')
        },
        {
          deviceId: androidOk.deviceId,
          x25519PublicKeyRaw: Buffer.from(androidOk.x25519PublicKeyHex, 'hex')
        }
      ]
    })
    expect(issued.newKeyEpoch).toBe(3)
    const unwrappedE3 = verifyAndUnwrapEpochBundle(
      issued.epochBundlePayload,
      issued.adminSignatureB64,
      adminPair.publicKeyRaw,
      androidOk.deviceId,
      Buffer.from(androidOk.x25519PrivateKeyHex, 'hex')
    )
    expect(unwrappedE3.masterKey.equals(issued.newMasterKey)).toBe(true)
  })

  it('matches Noise-style QR pairing session key & 6-digit SAS verification code byte-for-byte', () => {
    const pv = VECTORS.pairingHandshakeAndSas
    const initEph = x25519FromRawPrivate(Buffer.from(pv.initiatorEphemeralX25519PrivateHex, 'hex'))
    const respEph = x25519FromRawPrivate(Buffer.from(pv.responderEphemeralX25519PrivateHex, 'hex'))
    const res = computePairingSessionAndSas({
      pairingSessionId: pv.pairingSessionId,
      challengeB64: pv.challengeB64,
      localEphemeralX25519PrivRaw: initEph.privateKeyRaw,
      remoteEphemeralX25519PubRaw: respEph.publicKeyRaw,
      initiatorEd25519PubRaw: Buffer.from(VECTORS.devices.androidSurviving.ed25519PublicKeyHex, 'hex'),
      initiatorX25519EphPubRaw: initEph.publicKeyRaw,
      responderEd25519PubRaw: Buffer.from(VECTORS.devices.desktop.ed25519PublicKeyHex, 'hex'),
      responderX25519EphPubRaw: respEph.publicKeyRaw
    })
    expect(res.sessionKey.toString('hex')).toBe(pv.expectedSessionKeyHex)
    expect(res.sasCode).toBe(pv.expectedSas6DigitCode)
  })

  it('enforces strict OperationValidator rules eliminating P0-06 (no fallback account, no unknown->BUY, no missing qty->1, rejects revoked actor)', () => {
    const ledgerId = VECTORS.hkdfSubkeys.ledgerIdHex
    const desktopDev = VECTORS.devices.desktop
    const lostDev = VECTORS.devices.androidLostRevoked

    const makeSignedOp = (
      overrides: Record<string, unknown>,
      signerSeedHex = desktopDev.ed25519SeedHex,
      signerId = desktopDev.deviceId
    ) => {
      const base = {
        ...VECTORS.operationHashAndEd25519Signature.operationBodyWithoutHashOrSig,
        actorId: signerId,
        ...overrides
      }
      const hash = crypto
        .createHash('sha256')
        .update(canonicalJsonStringify(base), 'utf8')
        .digest('hex')
      const sig = signOperationHash(hash, Buffer.from(signerSeedHex, 'hex'))
      return { ...base, operationHash: hash, actorSignatureB64: sig }
    }

    const baseCtx = {
      expectedLedgerId: ledgerId,
      trustedDevices: new Map([
        [
          desktopDev.deviceId,
          {
            deviceId: desktopDev.deviceId,
            ed25519PublicKeyRaw: Buffer.from(desktopDev.ed25519PublicKeyHex, 'hex'),
            status: 'active' as const
          }
        ],
        [
          lostDev.deviceId,
          {
            deviceId: lostDev.deviceId,
            ed25519PublicKeyRaw: Buffer.from(lostDev.ed25519PublicKeyHex, 'hex'),
            status: 'revoked' as const
          }
        ]
      ]),
      existingAccountIds: new Set(['acc-broker-cn'])
    }

    // 1. Valid BUY passes
    const validOp = makeSignedOp({})
    expect(validateIncomingOperation(validOp, baseCtx).status).toBe('valid')

    // 2. Missing referenced account -> Pending (NEVER falls back to accounts[0]!)
    const missingAccOp = makeSignedOp({
      payload: { ...validOp.payload, accountId: 'acc-not-synced-yet' }
    })
    const missingAccRes = validateIncomingOperation(missingAccOp, baseCtx)
    expect(missingAccRes.status).toBe('pending')
    if (missingAccRes.status === 'pending') {
      expect(missingAccRes.pendingReason).toBe('MISSING_PREREQUISITE_ENTITY')
    }

    // 3. Unknown future opType -> Quarantined (NEVER coerced to BUY!)
    const futureOp = makeSignedOp({ opType: 'FUTURE_DERIVATIVE_V2' })
    const futureRes = validateIncomingOperation(futureOp, baseCtx)
    expect(futureRes.status).toBe('quarantined')
    if (futureRes.status === 'quarantined') {
      expect(futureRes.conflictKind).toBe('unknown_op_type')
    }

    // 4. Missing quantity on BUY -> Rejected (NEVER defaulted to 1!)
    const missingQtyOp = makeSignedOp({
      payload: { ...validOp.payload, quantity: undefined }
    })
    const missingQtyRes = validateIncomingOperation(missingQtyOp, baseCtx)
    expect(missingQtyRes.status).toBe('rejected')
    if (missingQtyRes.status === 'rejected') {
      expect(missingQtyRes.errorCode).toBe('INVALID_PAYLOAD')
    }

    // 5. >6 decimal price -> Rejected (PRECISION_EXCEEDED)
    const badPriceOp = makeSignedOp({
      payload: { ...validOp.payload, unitPrice: '0.0000001' }
    })
    const badPriceRes = validateIncomingOperation(badPriceOp, baseCtx)
    expect(badPriceRes.status).toBe('rejected')
    if (badPriceRes.status === 'rejected') {
      expect(badPriceRes.errorCode).toBe('PRECISION_EXCEEDED')
    }

    // 6. Revoked device sending op -> Rejected (DEVICE_REVOKED)
    const revokedOp = makeSignedOp({}, lostDev.ed25519SeedHex, lostDev.deviceId)
    const revokedRes = validateIncomingOperation(revokedOp, baseCtx)
    expect(revokedRes.status).toBe('rejected')
    if (revokedRes.status === 'rejected') {
      expect(revokedRes.errorCode).toBe('DEVICE_REVOKED')
    }

    // 7. Tampered operationHash -> Quarantined (operation_hash_tampering)
    const tamperedOp = { ...validOp, payload: { ...validOp.payload, unitPrice: '99.990000' } }
    const tamperedRes = validateIncomingOperation(tamperedOp, baseCtx)
    expect(tamperedRes.status).toBe('quarantined')
    if (tamperedRes.status === 'quarantined') {
      expect(tamperedRes.conflictKind).toBe('operation_hash_tampering')
    }

    // 8. Wire-interop with Kotlin kotlinx.serialization (encodeDefaults = true):
    // Incoming non-batch op carrying explicit `"batchSize": null, "batchIndex": null` MUST pass hash check!
    const kotlinWireOp = JSON.parse(
      JSON.stringify({ ...validOp, batchSize: null, batchIndex: null })
    )
    expect(validateIncomingOperation(kotlinWireOp, baseCtx).status).toBe('valid')

    // Non-null tampered batchSize MUST still trigger HASH_MISMATCH quarantine!
    const tamperedBatchSizeOp = { ...validOp, batchSize: 2, batchIndex: 0 }
    const tamperedBatchRes = validateIncomingOperation(tamperedBatchSizeOp, baseCtx)
    expect(tamperedBatchRes.status).toBe('quarantined')
    if (tamperedBatchRes.status === 'quarantined') {
      expect(tamperedBatchRes.conflictKind).toBe('operation_hash_tampering')
    }
  })
})
