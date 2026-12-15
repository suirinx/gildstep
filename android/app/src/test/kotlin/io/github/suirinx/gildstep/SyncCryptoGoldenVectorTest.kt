package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.sync.protocol.CanonicalJson
import io.github.suirinx.gildstep.sync.protocol.EpochRotationBundlePayload
import io.github.suirinx.gildstep.sync.protocol.PassphraseMasterKeyEnvelope
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.SyncCryptoErrorCode
import io.github.suirinx.gildstep.sync.protocol.SyncCryptoException
import io.github.suirinx.gildstep.sync.protocol.VaultKeyManager
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.BeforeClass
import org.junit.Test

/**
 * Verifies 100% byte-for-byte parity between Android Kotlin (BouncyCastle 1.79 + JCA AES-GCM)
 * and Desktop Node.js crypto against EVERY golden vector in `docs/sync-crypto-golden-vectors.json`!
 */
class SyncCryptoGoldenVectorTest {

    companion object {
        private val json = Json { ignoreUnknownKeys = true }
        private lateinit var root: JsonObject

        @JvmStatic
        @BeforeClass
        fun loadGoldenVectors() {
            val file = locateDocsFile("sync-crypto-golden-vectors.json")
            root = json.parseToJsonElement(file.readText(Charsets.UTF_8)).jsonObject
        }

        private fun locateDocsFile(fileName: String): File {
            var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
            repeat(6) {
                if (dir == null) return@repeat
                val candidate = File(dir, "docs/$fileName")
                if (candidate.isFile) return candidate
                dir = dir.parentFile
            }
            error("Unable to locate docs/$fileName walking up from ${System.getProperty("user.dir")}")
        }
    }

    @Test
    fun `scrypt KDF ASCII and UTF-8 CJK match Desktop vectors byte-for-byte`() {
        val list = root.getValue("scryptKdf").jsonArray
        assertTrue(list.size >= 2)
        for (el in list) {
            val v = el.jsonObject
            val passphrase = v.getValue("passphrase").jsonPrimitive.content
            val salt = SyncCrypto.hexDecode(v.getValue("saltHex").jsonPrimitive.content)
            val n = v.getValue("N").jsonPrimitive.int
            val r = v.getValue("r").jsonPrimitive.int
            val p = v.getValue("p").jsonPrimitive.int
            val dkLen = v.getValue("dkLen").jsonPrimitive.int
            val expectedHex = v.getValue("expectedKeyHex").jsonPrimitive.content
            val expectedB64 = v.getValue("expectedKeyBase64").jsonPrimitive.content

            val actual = SyncCrypto.deriveScryptKey(passphrase, salt, n, r, p, dkLen)
            assertEquals("scrypt hex mismatch for ${v["id"]}", expectedHex, SyncCrypto.hexEncode(actual))
            assertEquals("scrypt b64 mismatch for ${v["id"]}", expectedB64, SyncCrypto.b64Encode(actual))
        }
    }

    @Test
    fun `HKDF-SHA256 4 subkeys match Desktop vectors across epoch 1 and epoch 2`() {
        val hkdf = root.getValue("hkdfSubkeys").jsonObject
        val ledgerId = hkdf.getValue("ledgerIdHex").jsonPrimitive.content
        for (epochName in listOf("epoch1", "epoch2")) {
            val ep = hkdf.getValue(epochName).jsonObject
            val masterKey = SyncCrypto.hexDecode(ep.getValue("vaultMasterKeyHex").jsonPrimitive.content)
            val sub = SyncCrypto.deriveSubkeys(masterKey, ledgerId)
            assertEquals("$epochName opEncKey", ep.getValue("opEncKeyHex").jsonPrimitive.content, SyncCrypto.hexEncode(sub.opEncKey))
            assertEquals("$epochName checkpointEncKey", ep.getValue("checkpointEncKeyHex").jsonPrimitive.content, SyncCrypto.hexEncode(sub.checkpointEncKey))
            assertEquals("$epochName backupEncKey", ep.getValue("backupEncKeyHex").jsonPrimitive.content, SyncCrypto.hexEncode(sub.backupEncKey))
            assertEquals("$epochName deviceMgmtSubkey", ep.getValue("deviceMgmtSubkeyHex").jsonPrimitive.content, SyncCrypto.hexEncode(sub.deviceMgmtSubkey))
        }
    }

    @Test
    fun `passphrase master key envelope wraps and unwraps byte-for-byte`() {
        val vec = root.getValue("passphraseMasterKeyEnvelopeEpoch1").jsonObject
        val ledgerId = vec.getValue("ledgerIdHex").jsonPrimitive.content
        val keyEpoch = vec.getValue("keyEpoch").jsonPrimitive.int
        val passphrase = vec.getValue("passphrase").jsonPrimitive.content
        val masterKey = SyncCrypto.hexDecode(vec.getValue("vaultMasterKeyHex").jsonPrimitive.content)
        val envVec = vec.getValue("envelope").jsonObject
        val salt = SyncCrypto.hexDecode(envVec.getValue("saltHex").jsonPrimitive.content)
        val iv = SyncCrypto.hexDecode(envVec.getValue("ivHex").jsonPrimitive.content)

        val wrapped = SyncCrypto.wrapMasterKeyWithPassphrase(
            masterKey = masterKey,
            passphrase = passphrase,
            ledgerIdHex = ledgerId,
            keyEpoch = keyEpoch,
            saltOverride = salt,
            ivOverride = iv,
        )
        assertEquals(envVec.getValue("ciphertextWithTagBase64").jsonPrimitive.content, wrapped.ciphertextWithTagBase64)

        val unwrapped = SyncCrypto.unwrapMasterKeyWithPassphrase(wrapped, passphrase, ledgerId, keyEpoch)
        assertArrayEquals(masterKey, unwrapped)
    }

    @Test
    fun `Ed25519 and X25519 device identities and IDs match Desktop vectors`() {
        val devs = root.getValue("devices").jsonObject
        for (name in listOf("desktop", "androidSurviving", "androidLostRevoked")) {
            val d = devs.getValue(name).jsonObject
            val edSeed = SyncCrypto.hexDecode(d.getValue("ed25519SeedHex").jsonPrimitive.content)
            val xPriv = SyncCrypto.hexDecode(d.getValue("x25519PrivateKeyHex").jsonPrimitive.content)
            val identity = SyncCrypto.deriveDeviceIdentityKeys(edSeed, xPriv)
            assertEquals("$name deviceId", d.getValue("deviceId").jsonPrimitive.content, identity.deviceId)
            assertEquals("$name edPub", d.getValue("ed25519PublicKeyHex").jsonPrimitive.content, SyncCrypto.hexEncode(identity.ed25519PublicKeyRaw))
            assertEquals("$name edPubB64", d.getValue("ed25519PublicKeyB64").jsonPrimitive.content, SyncCrypto.b64Encode(identity.ed25519PublicKeyRaw))
            assertEquals("$name xPub", d.getValue("x25519PublicKeyHex").jsonPrimitive.content, SyncCrypto.hexEncode(identity.x25519PublicKeyRaw))
            assertEquals("$name xPubB64", d.getValue("x25519PublicKeyB64").jsonPrimitive.content, SyncCrypto.b64Encode(identity.x25519PublicKeyRaw))
        }
    }

    @Test
    fun `operation canonical JSON, SHA-256 hash, and Ed25519 signature match byte-for-byte`() {
        val opVec = root.getValue("operationHashAndEd25519Signature").jsonObject
        val body = opVec.getValue("operationBodyWithoutHashOrSig")
        val desktopDev = root.getValue("devices").jsonObject.getValue("desktop").jsonObject
        val edSeed = SyncCrypto.hexDecode(desktopDev.getValue("ed25519SeedHex").jsonPrimitive.content)
        val edPub = SyncCrypto.hexDecode(desktopDev.getValue("ed25519PublicKeyHex").jsonPrimitive.content)

        val actualCanonical = CanonicalJson.stringify(body)
        assertEquals(opVec.getValue("canonicalJson").jsonPrimitive.content, actualCanonical)

        val actualHash = SyncCrypto.computeOperationHash(body)
        assertEquals(opVec.getValue("expectedOperationHashHex").jsonPrimitive.content, actualHash)

        val actualSigB64 = SyncCrypto.signOperationHash(actualHash, edSeed)
        assertEquals(opVec.getValue("expectedSignatureBase64").jsonPrimitive.content, actualSigB64)
        assertTrue(SyncCrypto.verifyOperationSignature(actualHash, actualSigB64, edPub))
        assertFalse(SyncCrypto.verifyOperationSignature("0".repeat(64), actualSigB64, edPub))
    }

    @Test
    fun `GSOP1 packets epoch1, checkpoint, epoch2, tampered AAD, and epoch isolation match byte-for-byte`() {
        val hkdf = root.getValue("hkdfSubkeys").jsonObject
        val ledgerId = hkdf.getValue("ledgerIdHex").jsonPrimitive.content
        val mk1 = SyncCrypto.hexDecode(hkdf.getValue("epoch1").jsonObject.getValue("vaultMasterKeyHex").jsonPrimitive.content)
        val mk2 = SyncCrypto.hexDecode(hkdf.getValue("epoch2").jsonObject.getValue("vaultMasterKeyHex").jsonPrimitive.content)

        val keyManagerBoth = VaultKeyManager(ledgerId).apply {
            setMasterKey(1, mk1, makeActive = false)
            setMasterKey(2, mk2, makeActive = true)
        }
        val keyManagerEpoch1Only = VaultKeyManager(ledgerId).apply {
            setMasterKey(1, mk1, makeActive = true)
        }

        val gsop = root.getValue("gsop1Packets").jsonObject
        for (caseName in listOf("opBatchEpoch1", "checkpointEpoch1", "opBatchEpoch2")) {
            val c = gsop.getValue(caseName).jsonObject
            val hdr = c.getValue("header").jsonObject
            val kind = hdr.getValue("kind").jsonPrimitive.content
            val keyEpoch = hdr.getValue("keyEpoch").jsonPrimitive.int
            val iv = SyncCrypto.hexDecode(c.getValue("ivHex").jsonPrimitive.content)
            val plain = SyncCrypto.hexDecode(c.getValue("plaintextHex").jsonPrimitive.content)

            val encoded = keyManagerBoth.encodePacket(
                kind = kind,
                plaintext = plain,
                keyEpoch = keyEpoch,
                compression = "none",
                ivOverride = iv,
            )
            assertEquals("$caseName headerJson", c.getValue("headerJson").jsonPrimitive.content, encoded.headerJson)
            assertEquals("$caseName packetHex", c.getValue("packetHex").jsonPrimitive.content, SyncCrypto.hexEncode(encoded.packet))
            assertEquals("$caseName packetSha256", c.getValue("packetSha256").jsonPrimitive.content, encoded.packetSha256)
            assertEquals("$caseName byteLength", c.getValue("byteLength").jsonPrimitive.int, encoded.packet.size)

            val decoded = keyManagerBoth.decodePacket(encoded.packet)
            assertArrayEquals(plain, decoded.plaintext)
        }

        // Negative 1: 1-byte flip in GSOP1 JSON header AAD MUST fail AES-GCM auth
        val tamperedBytes = SyncCrypto.hexDecode(
            gsop.getValue("negativeTamperedAad").jsonObject.getValue("tamperedPacketHex").jsonPrimitive.content,
        )
        try {
            keyManagerBoth.decodePacket(tamperedBytes)
            fail("Expected tampered GSOP1 AAD to throw SyncCryptoException")
        } catch (e: SyncCryptoException) {
            assertEquals(SyncCryptoErrorCode.DECRYPT_FAILED, e.code)
        }

        // Negative 2: Revoked device holding ONLY epoch 1 MUST fail to decrypt epoch 2 packet
        val ep2Packet = SyncCrypto.hexDecode(
            gsop.getValue("negativeEpoch1KeyCannotDecryptEpoch2").jsonObject.getValue("packetHex").jsonPrimitive.content,
        )
        try {
            keyManagerEpoch1Only.decodePacket(ep2Packet)
            fail("Expected epoch-1-only keyring to fail decrypting epoch-2 packet")
        } catch (e: SyncCryptoException) {
            assertEquals(SyncCryptoErrorCode.UNKNOWN_KEY_EPOCH, e.code)
        }
    }

    @Test
    fun `GSBACKUP portable encrypted archive matches Desktop vector byte-for-byte`() {
        val vec = root.getValue("gsbackupArchive").jsonObject
        val passphrase = vec.getValue("passphrase").jsonPrimitive.content
        val salt = SyncCrypto.hexDecode(vec.getValue("saltHex").jsonPrimitive.content)
        val iv = SyncCrypto.hexDecode(vec.getValue("ivHex").jsonPrimitive.content)
        val plain = SyncCrypto.hexDecode(vec.getValue("plaintextHex").jsonPrimitive.content)
        val createdAt = vec.getValue("header").jsonObject.getValue("createdAt").jsonPrimitive.content

        val encoded = SyncCrypto.encodeGsbackupArchive(
            plaintextBytes = plain,
            passphrase = passphrase,
            saltOverride = salt,
            ivOverride = iv,
            compression = "none",
            createdAt = createdAt,
        )
        assertEquals(vec.getValue("frameHex").jsonPrimitive.content, SyncCrypto.hexEncode(encoded.frame))
        assertEquals(vec.getValue("frameBase64").jsonPrimitive.content, SyncCrypto.b64Encode(encoded.frame))
        assertEquals(vec.getValue("frameSha256").jsonPrimitive.content, encoded.sha256)

        val decoded = SyncCrypto.decodeGsbackupArchive(encoded.frame, passphrase)
        assertArrayEquals(plain, decoded.plaintext)
    }

    @Test
    fun `AdminRevocationKey, X25519 epoch2 unwrap, and forged counter-revocation rejection match byte-for-byte`() {
        val hkdf = root.getValue("hkdfSubkeys").jsonObject
        val ledgerId = hkdf.getValue("ledgerIdHex").jsonPrimitive.content
        val expectedMk2 = SyncCrypto.hexDecode(hkdf.getValue("epoch2").jsonObject.getValue("vaultMasterKeyHex").jsonPrimitive.content)

        val rev = root.getValue("adminRevocationAndKeyEpochRotation").jsonObject
        val passphrase = rev.getValue("recoveryPassphrase").jsonPrimitive.content
        val adminSalt = SyncCrypto.hexDecode(rev.getValue("adminSaltHex").jsonPrimitive.content)

        val (adminSeed, adminPub) = SyncCrypto.deriveAdminRevocationKeyPair(passphrase, adminSalt, ledgerId)
        assertEquals(rev.getValue("adminEd25519SeedHex").jsonPrimitive.content, SyncCrypto.hexEncode(adminSeed))
        assertEquals(rev.getValue("adminEd25519PublicKeyHex").jsonPrimitive.content, SyncCrypto.hexEncode(adminPub))

        val payload = json.decodeFromString(
            EpochRotationBundlePayload.serializer(),
            rev.getValue("epoch2BundlePayload").toString(),
        )
        assertEquals(rev.getValue("epoch2BundleCanonicalJson").jsonPrimitive.content, SyncCrypto.canonicalizeEpochBundlePayload(payload))

        val adminSigB64 = rev.getValue("epoch2AdminSignatureB64").jsonPrimitive.content
        assertTrue(SyncCrypto.verifyEpochBundleAdminSignature(payload, adminSigB64, adminPub))

        // Surviving Android device unwraps epoch 2 master key via X25519 + HKDF + AES-GCM
        val survivingDev = root.getValue("devices").jsonObject.getValue("androidSurviving").jsonObject
        val unwrapped = SyncCrypto.verifyAndUnwrapEpochBundle(
            bundle = payload,
            adminSignatureB64 = adminSigB64,
            pinnedAdminPublicKeyRaw = adminPub,
            localDeviceId = survivingDev.getValue("deviceId").jsonPrimitive.content,
            localX25519PrivRaw = SyncCrypto.hexDecode(survivingDev.getValue("x25519PrivateKeyHex").jsonPrimitive.content),
        )
        assertEquals(2, unwrapped.keyEpoch)
        assertArrayEquals(expectedMk2, unwrapped.masterKey)

        // Revoked Android device is NOT in recipients -> MUST throw RECIPIENT_NOT_AUTHORIZED
        val lostDev = root.getValue("devices").jsonObject.getValue("androidLostRevoked").jsonObject
        try {
            SyncCrypto.verifyAndUnwrapEpochBundle(
                bundle = payload,
                adminSignatureB64 = adminSigB64,
                pinnedAdminPublicKeyRaw = adminPub,
                localDeviceId = lostDev.getValue("deviceId").jsonPrimitive.content,
                localX25519PrivRaw = SyncCrypto.hexDecode(lostDev.getValue("x25519PrivateKeyHex").jsonPrimitive.content),
            )
            fail("Revoked device MUST NOT unwrap epoch 2 key")
        } catch (e: SyncCryptoException) {
            assertEquals(SyncCryptoErrorCode.RECIPIENT_NOT_AUTHORIZED, e.code)
        }

        // Forged counter-revocation signed by stolen device key MUST fail AdminRevocationKey verification!
        val forged = rev.getValue("negativeForgedCounterRevocation").jsonObject
        val forgedPayload = json.decodeFromString(
            EpochRotationBundlePayload.serializer(),
            forged.getValue("forgedPayload").toString(),
        )
        val forgedSig = forged.getValue("forgedSignatureB64").jsonPrimitive.content
        assertFalse(SyncCrypto.verifyEpochBundleAdminSignature(forgedPayload, forgedSig, adminPub))
    }

    @Test
    fun `pairing handshake session key and 6-digit SAS 635236 match Desktop vector byte-for-byte`() {
        val pair = root.getValue("pairingHandshakeAndSas").jsonObject
        val devs = root.getValue("devices").jsonObject
        val initiatorEdPub = SyncCrypto.hexDecode(devs.getValue("androidSurviving").jsonObject.getValue("ed25519PublicKeyHex").jsonPrimitive.content)
        val responderEdPub = SyncCrypto.hexDecode(devs.getValue("desktop").jsonObject.getValue("ed25519PublicKeyHex").jsonPrimitive.content)

        val initEphPriv = SyncCrypto.hexDecode(pair.getValue("initiatorEphemeralX25519PrivateHex").jsonPrimitive.content)
        val initEphPub = SyncCrypto.hexDecode(pair.getValue("initiatorEphemeralX25519PublicHex").jsonPrimitive.content)
        val respEphPriv = SyncCrypto.hexDecode(pair.getValue("responderEphemeralX25519PrivateHex").jsonPrimitive.content)
        val respEphPub = SyncCrypto.hexDecode(pair.getValue("responderEphemeralX25519PublicHex").jsonPrimitive.content)

        val resInitiator = SyncCrypto.computePairingSessionAndSas(
            pairingSessionId = pair.getValue("pairingSessionId").jsonPrimitive.content,
            challengeB64 = pair.getValue("challengeB64").jsonPrimitive.content,
            localEphemeralX25519PrivRaw = initEphPriv,
            remoteEphemeralX25519PubRaw = respEphPub,
            initiatorEd25519PubRaw = initiatorEdPub,
            initiatorX25519EphPubRaw = initEphPub,
            responderEd25519PubRaw = responderEdPub,
            responderX25519EphPubRaw = respEphPub,
        )
        val resResponder = SyncCrypto.computePairingSessionAndSas(
            pairingSessionId = pair.getValue("pairingSessionId").jsonPrimitive.content,
            challengeB64 = pair.getValue("challengeB64").jsonPrimitive.content,
            localEphemeralX25519PrivRaw = respEphPriv,
            remoteEphemeralX25519PubRaw = initEphPub,
            initiatorEd25519PubRaw = initiatorEdPub,
            initiatorX25519EphPubRaw = initEphPub,
            responderEd25519PubRaw = responderEdPub,
            responderX25519EphPubRaw = respEphPub,
        )

        assertEquals(pair.getValue("transcriptHashHex").jsonPrimitive.content, resInitiator.transcriptHashHex)
        assertEquals(pair.getValue("expectedSessionKeyHex").jsonPrimitive.content, SyncCrypto.hexEncode(resInitiator.sessionKey))
        assertEquals(pair.getValue("expectedSas6DigitCode").jsonPrimitive.content, resInitiator.sasCode)
        assertEquals("635236", resInitiator.sasCode)
        assertEquals(resInitiator.sasCode, resResponder.sasCode)
        assertArrayEquals(resInitiator.sessionKey, resResponder.sessionKey)
    }
}
