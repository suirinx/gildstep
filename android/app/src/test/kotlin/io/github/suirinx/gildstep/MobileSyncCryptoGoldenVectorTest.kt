package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.crypto.MobileSyncCodecErrorCode
import io.github.suirinx.gildstep.crypto.MobileSyncCodecException
import io.github.suirinx.gildstep.crypto.MobileSyncCrypto
import io.github.suirinx.gildstep.model.MobileDraftEntryPayload
import io.github.suirinx.gildstep.model.MobileDraftPayloadV1
import io.github.suirinx.gildstep.model.MobileSyncConstants
import io.github.suirinx.gildstep.model.PairingConfig
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64
import java.util.zip.GZIPOutputStream
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class MobileSyncCryptoGoldenVectorTest {

    private val json = Json { ignoreUnknownKeys = true }

    private fun loadGoldenVectorJson(): JsonObject {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
        var target: File? = null
        repeat(6) {
            val candidate = File(dir, "docs/mobile-crypto-golden-vectors.json")
            if (candidate.isFile) {
                target = candidate
                return@repeat
            }
            dir = dir?.parentFile
        }
        val file = target ?: error("Could not locate docs/mobile-crypto-golden-vectors.json from ${System.getProperty("user.dir")}")
        return json.parseToJsonElement(file.readText(Charsets.UTF_8)).jsonObject
    }

    @Test
    fun hfprojGoldenVectorMatchesByteForByte() {
        val root = loadGoldenVectorJson()
        val hfproj = root["hfproj"]!!.jsonObject

        val passphrase = hfproj["passphrase"]!!.jsonPrimitive.content
        val saltHex = hfproj["saltHex"]!!.jsonPrimitive.content
        val expectedDerivedKeyHex = hfproj["derivedKeyHex"]!!.jsonPrimitive.content
        val expectedAadHex = hfproj["aadHex"]!!.jsonPrimitive.content
        val expectedAadLen = hfproj["aadByteLength"]!!.jsonPrimitive.int
        val frameBytes = Base64.getDecoder().decode(hfproj["frameBase64"]!!.jsonPrimitive.content)
        val expectedSha256 = hfproj["frameSha256"]!!.jsonPrimitive.content
        val expectedSize = hfproj["frameSizeBytes"]!!.jsonPrimitive.int

        // 1. Verify scrypt(16384, 8, 1, 32) derived key byte-for-byte
        val derivedKey = MobileSyncCrypto.deriveMobileSyncKey(passphrase, MobileSyncCrypto.fromHex(saltHex))
        assertEquals(expectedDerivedKeyHex, MobileSyncCrypto.toHex(derivedKey))

        // 2. Verify AAD prefix slice matches golden vector byte-for-byte
        assertEquals(expectedSize, frameBytes.size)
        assertEquals(expectedAadHex, MobileSyncCrypto.toHex(frameBytes.copyOfRange(0, expectedAadLen)))

        // 3. Decrypt GSPROJ golden frame and assert every field
        val decoded = MobileSyncCrypto.decodeHfProj(frameBytes, passphrase)
        assertEquals(expectedSha256, decoded.sha256Hex)
        assertEquals(expectedSize, decoded.sizeBytes)
        assertEquals("GSPROJ", decoded.header.magic)
        assertEquals("real", decoded.header.profile)
        assertEquals(MobileSyncConstants.MOBILE_CRYPTO_APP_ID, decoded.header.appId)
        assertEquals(8L, decoded.header.sourceLedgerRevision)

        assertEquals("CNY", decoded.payload.baseCurrency)
        assertEquals(125_000_000L, decoded.payload.overview.netWorthBaseMinor)
        assertEquals(23_500_000L, decoded.payload.cashMetrics.trueInvestableCashBaseMinor)
        assertEquals(1, decoded.payload.holdings.size)
        assertEquals(24_500_000_000_000L, decoded.payload.holdings[0].quantityScaled)
        assertEquals(listOf("11111111-2222-4333-8444-555555555555"), decoded.payload.acknowledgedDraftIds)

        // 4. Tamper tests (wrong passphrase, tampered AAD, tampered auth tag)
        assertCodecError(MobileSyncCodecErrorCode.DECRYPT_FAILED) {
            MobileSyncCrypto.decodeHfProj(frameBytes, "wrong-passphrase-12345")
        }
        val tamperedTag = frameBytes.copyOf().apply { this[size - 1] = (this[size - 1].toInt() xor 0x01).toByte() }
        assertCodecError(MobileSyncCodecErrorCode.DECRYPT_FAILED) {
            MobileSyncCrypto.decodeHfProj(tamperedTag, passphrase)
        }
        // Modify a non-schema timestamp digit inside the AAD header JSON
        val aadTampered = frameBytes.copyOf()
        val idx2026 = String(aadTampered, 0, expectedAadLen, Charsets.UTF_8).indexOf("08:00:00")
        assertTrue(idx2026 > 10)
        aadTampered[idx2026 + 1] = '9'.code.toByte()
        assertCodecError(MobileSyncCodecErrorCode.DECRYPT_FAILED) {
            MobileSyncCrypto.decodeHfProj(aadTampered, passphrase)
        }
    }

    @Test
    fun hfdraftGoldenVectorEncodesAndDecodesByteForByte() {
        val root = loadGoldenVectorJson()
        val hfdraft = root["hfdraft"]!!.jsonObject

        val passphrase = hfdraft["passphrase"]!!.jsonPrimitive.content
        val salt = MobileSyncCrypto.fromHex(hfdraft["saltHex"]!!.jsonPrimitive.content)
        val iv = MobileSyncCrypto.fromHex(hfdraft["ivHex"]!!.jsonPrimitive.content)
        val expectedDerivedKeyHex = hfdraft["derivedKeyHex"]!!.jsonPrimitive.content
        val expectedAadHex = hfdraft["aadHex"]!!.jsonPrimitive.content
        val expectedCiphertextHex = hfdraft["ciphertextHex"]!!.jsonPrimitive.content
        val expectedAuthTagHex = hfdraft["authTagHex"]!!.jsonPrimitive.content
        val expectedFrameBase64 = hfdraft["frameBase64"]!!.jsonPrimitive.content
        val expectedSha256 = hfdraft["frameSha256"]!!.jsonPrimitive.content
        val expectedFileName = hfdraft["fileName"]!!.jsonPrimitive.content
        val expectedSize = hfdraft["frameSizeBytes"]!!.jsonPrimitive.int

        val derivedKey = MobileSyncCrypto.deriveMobileSyncKey(passphrase, salt)
        assertEquals(expectedDerivedKeyHex, MobileSyncCrypto.toHex(derivedKey))

        val payload = MobileDraftPayloadV1(
            draftId = "11111111-2222-4333-8444-555555555555",
            idempotencyKey = "mob-idem-android-00000042",
            deviceId = "dev-android-9f2a1c3b",
            createdAt = "2026-12-15T09:30:00.000Z",
            baseLedgerRevision = 8L,
            draftKind = "transaction_draft",
            payload = MobileDraftEntryPayload(
                eventDate = "2026-12-15",
                currency = "CNY",
                amountMinor = 400_000L,
                eventType = "BUY",
                symbol = "510300",
                market = "CN_ETF",
                quantityScaled = 100_000_000_000L,
                unitPriceScaled = 400_000_000L,
                feeMinor = 120L,
                taxMinor = 0L,
                accountRefId = "acc-cn-broker-1",
                note = "Mobile DCA buy 1000 shares CSI 300 ETF",
            ),
        )

        val encoded = MobileSyncCrypto.encodeHfDraft(
            payload = payload,
            seq = 42,
            passphrase = passphrase,
            saltOverride = salt,
            ivOverride = iv,
            createdAtOverride = "2026-12-15T09:30:00.000Z",
        )

        assertEquals(expectedAadHex, MobileSyncCrypto.toHex(encoded.aadBytes))
        assertEquals(expectedCiphertextHex, MobileSyncCrypto.toHex(encoded.ciphertext))
        assertEquals(expectedAuthTagHex, MobileSyncCrypto.toHex(encoded.authTag))
        assertEquals(expectedFrameBase64, MobileSyncCrypto.toBase64(encoded.frame))
        assertEquals(expectedSha256, encoded.sha256Hex)
        assertEquals(expectedSize, encoded.sizeBytes)
        assertEquals(expectedFileName, encoded.fileName)
        assertTrue(MobileSyncCrypto.isValidDraftFileName(encoded.fileName))

        val decoded = MobileSyncCrypto.decodeHfDraft(encoded.frame, passphrase)
        assertEquals(payload, decoded.payload)
        assertEquals(42, decoded.header.seq)
        assertEquals(expectedSha256, decoded.sha256Hex)
    }

    @Test
    fun v11EditAndReverseActivityDraftRoundTrip() {
        val passphrase = "strong-test-passphrase-2026"
        val editPayload = MobileDraftPayloadV1(
            draftId = "22222222-3333-4444-8555-666666666666",
            idempotencyKey = "mob-idem-edit-0001",
            deviceId = "dev-android-abcdef12",
            createdAt = "2026-12-15T10:00:00.000Z",
            baseLedgerRevision = 12L,
            draftKind = "edit_activity_draft",
            payload = MobileDraftEntryPayload(
                eventDate = "2026-12-14",
                currency = "CNY",
                amountMinor = 405_000L,
                quantityScaled = 100_000_000_000L,
                priceScaled = 405_000_000L,
                feeMinor = 150L,
                taxMinor = 0L,
                targetEventId = "evt-real-8891",
                reason = "Corrected execution price from broker slip",
            ),
        )
        val encEdit = MobileSyncCrypto.encodeHfDraft(editPayload, seq = 1, passphrase = passphrase)
        val decEdit = MobileSyncCrypto.decodeHfDraft(encEdit.frame, passphrase)
        assertEquals("edit_activity_draft", decEdit.payload.draftKind)
        assertEquals("evt-real-8891", decEdit.payload.payload.targetEventId)
        assertEquals(405_000_000L, decEdit.payload.payload.priceScaled)

        val revPayload = MobileDraftPayloadV1(
            draftId = "33333333-4444-4555-8666-777777777777",
            idempotencyKey = "mob-idem-rev-0002",
            deviceId = "dev-android-abcdef12",
            createdAt = "2026-12-15T10:05:00.000Z",
            baseLedgerRevision = 12L,
            draftKind = "reverse_activity_draft",
            payload = MobileDraftEntryPayload(
                eventDate = "2026-12-15",
                currency = "CNY",
                amountMinor = 0L,
                targetEventId = "evt-real-8892",
                reason = "Duplicate buy entry entered twice",
            ),
        )
        val encRev = MobileSyncCrypto.encodeHfDraft(revPayload, seq = 2, passphrase = passphrase)
        val decRev = MobileSyncCrypto.decodeHfDraft(encRev.frame, passphrase)
        assertEquals("reverse_activity_draft", decRev.payload.draftKind)
        assertEquals("evt-real-8892", decRev.payload.payload.targetEventId)
        assertEquals("Duplicate buy entry entered twice", decRev.payload.payload.reason)
    }

    @Test
    fun strict16KeyProjectionManifestValidation() {
        val root = loadGoldenVectorJson()
        val manifestJson = root["hfproj"]!!.jsonObject["manifest"]!!.toString()
        val parsed = MobileSyncCrypto.parseProjectionManifestStrict(manifestJson)
        assertEquals(1, parsed.formatVersion)
        assertEquals("real", parsed.profile)
        assertEquals(8L, parsed.revision)
        assertEquals(2251L, parsed.sizeBytes)

        // Any extra key MUST be rejected with MANIFEST_EXTRA_KEY (zero-sensitive-data redline)
        val withExtraKey = manifestJson.dropLast(1) + ""","netWorthBaseMinor":125000000}"""
        assertCodecError(MobileSyncCodecErrorCode.MANIFEST_EXTRA_KEY) {
            MobileSyncCrypto.parseProjectionManifestStrict(withExtraKey)
        }

        // Demo profile MUST be rejected
        val demoProfile = manifestJson.replace("\"profile\":\"real\"", "\"profile\":\"demo\"")
        assertCodecError(MobileSyncCodecErrorCode.MANIFEST_INVALID) {
            MobileSyncCrypto.parseProjectionManifestStrict(demoProfile)
        }

        // Legacy kdf label MUST be rejected
        val legacyKdf = manifestJson.replace("\"kdf\":\"scrypt\"", "\"kdf\":\"scrypt-16384-8-1\"")
        assertCodecError(MobileSyncCodecErrorCode.MANIFEST_INVALID) {
            MobileSyncCrypto.parseProjectionManifestStrict(legacyKdf)
        }

        // Path traversal in latestFile MUST be rejected
        val traversal = manifestJson.replace(parsed.latestFile, "../evil.gsproj")
        assertCodecError(MobileSyncCodecErrorCode.MANIFEST_INVALID) {
            MobileSyncCrypto.parseProjectionManifestStrict(traversal)
        }
    }

    @Test
    fun pairingUriParsingAndSecretRejection() {
        val app = MobileSyncConstants.MOBILE_CRYPTO_APP_ID
        val cs = MobileSyncConstants.MOBILE_CRYPTO_SPEC_LABEL

        // 1. Folder channel
        val folderUri = "gildstep://pair/v1?v=1&app=$app&ch=folder&dn=Desktop-7F3A&cs=$cs&fh=Gildstep-Sync"
        val parsedFolder = MobileSyncCrypto.parsePairingUri(folderUri)
        assertNull(parsedFolder.ephemeralLanToken)
        val folderCfg = parsedFolder.config as PairingConfig.Folder
        assertEquals("Desktop-7F3A", folderCfg.deviceName)
        assertEquals("Gildstep-Sync", folderCfg.folderHint)

        // 2. WebDAV channel
        val webdavUri = "gildstep://pair/v1?v=1&app=$app&ch=webdav&dn=Desktop-7F3A&cs=$cs" +
            "&wo=https%3A%2F%2Fdav.example.com%3A8443&wp=%2Fremote.php%2Fdav%2Ffiles%2Falice&wd=Gildstep-Sync&lan=0"
        val parsedDav = MobileSyncCrypto.parsePairingUri(webdavUri)
        val davCfg = parsedDav.config as PairingConfig.WebDav
        assertEquals("https://dav.example.com:8443", davCfg.webdavOrigin)
        assertEquals("/remote.php/dav/files/alice", davCfg.webdavBasePath)
        assertEquals("Gildstep-Sync", davCfg.webdavRemoteDir)
        assertFalse(davCfg.allowLocalHttpWebdav)

        // 3. LAN Wi-Fi channel
        val token = "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-abcd"
        val lanUri = "gildstep://pair/v1?channel=lan&lanUrl=http%3A%2F%2F192.168.1.50%3A19455" +
            "&lanToken=$token&v=1&app=$app&dn=Desktop-7F3A&cs=$cs"
        val parsedLan = MobileSyncCrypto.parsePairingUri(lanUri)
        assertEquals(token, parsedLan.ephemeralLanToken)
        val lanCfg = parsedLan.config as PairingConfig.Lan
        assertEquals("http://192.168.1.50:19455", lanCfg.lanUrl)

        // 4. Reject embedded userinfo
        assertCodecError(MobileSyncCodecErrorCode.INVALID_PAYLOAD) {
            MobileSyncCrypto.parsePairingUri("gildstep://user:secret@pair/v1?v=1&app=$app&ch=folder&dn=D&cs=$cs")
        }
        // 5. Reject forbidden secret params on folder/webdav (including token/pass/pwd/pin/key/user)
        for (badKey in listOf("pass", "passphrase", "pwd", "secret", "pin", "auth", "key", "user", "token")) {
            assertCodecError(MobileSyncCodecErrorCode.INVALID_PAYLOAD) {
                MobileSyncCrypto.parsePairingUri("$folderUri&$badKey=leaked")
            }
        }
        // 6. Reject passphrase even on LAN channel
        assertCodecError(MobileSyncCodecErrorCode.INVALID_PAYLOAD) {
            MobileSyncCrypto.parsePairingUri("$lanUri&passphrase=never-allowed")
        }
        // 7. Reject public IP and link-local 169.254.x.x on LAN channel
        assertCodecError(MobileSyncCodecErrorCode.INVALID_PAYLOAD) {
            MobileSyncCrypto.parsePairingUri(
                "gildstep://pair/v1?channel=lan&lanUrl=http%3A%2F%2F8.8.8.8%3A19455&lanToken=$token&v=1&app=$app&dn=D&cs=$cs",
            )
        }
        assertCodecError(MobileSyncCodecErrorCode.INVALID_PAYLOAD) {
            MobileSyncCrypto.parsePairingUri(
                "gildstep://pair/v1?channel=lan&lanUrl=http%3A%2F%2F169.254.169.254%3A19455&lanToken=$token&v=1&app=$app&dn=D&cs=$cs",
            )
        }
    }

    @Test
    fun hfprojGzipDecompressionWorksAndRespectsHeader() {
        val root = loadGoldenVectorJson()
        val hfproj = root["hfproj"]!!.jsonObject
        val passphrase = hfproj["passphrase"]!!.jsonPrimitive.content
        val payloadJson = hfproj["payloadJsonUtf8"]!!.jsonPrimitive.content
        val salt = MobileSyncCrypto.fromHex(hfproj["saltHex"]!!.jsonPrimitive.content)
        val iv = MobileSyncCrypto.fromHex(hfproj["ivHex"]!!.jsonPrimitive.content)

        // Compress payload with gzip and construct a valid GSPROJ gzip frame
        val gzOut = ByteArrayOutputStream()
        GZIPOutputStream(gzOut).use { it.write(payloadJson.toByteArray(Charsets.UTF_8)) }
        val gzBytes = gzOut.toByteArray()

        val headerJson = hfproj["headerJsonUtf8"]!!.jsonPrimitive.content
            .replace("\"compression\":\"none\"", "\"compression\":\"gzip\"")
        val headerBytes = headerJson.toByteArray(Charsets.UTF_8)
        val magic = "GSPROJ".toByteArray(Charsets.US_ASCII)
        val lenBytes = byteArrayOf(
            ((headerBytes.size ushr 24) and 0xFF).toByte(),
            ((headerBytes.size ushr 16) and 0xFF).toByte(),
            ((headerBytes.size ushr 8) and 0xFF).toByte(),
            (headerBytes.size and 0xFF).toByte(),
        )
        val aad = magic + lenBytes + headerBytes
        val key = MobileSyncCrypto.deriveMobileSyncKey(passphrase, salt)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        cipher.updateAAD(aad)
        val encrypted = cipher.doFinal(gzBytes)
        val frame = aad + encrypted

        val decoded = MobileSyncCrypto.decodeHfProj(frame, passphrase)
        assertEquals("gzip", decoded.header.compression)
        assertEquals(125_000_000L, decoded.payload.overview.netWorthBaseMinor)
        assertNotNull(decoded.sha256Hex)
    }

    private fun assertCodecError(expected: MobileSyncCodecErrorCode, block: () -> Unit) {
        try {
            block()
            fail("Expected MobileSyncCodecException($expected)")
        } catch (e: MobileSyncCodecException) {
            assertEquals("Unexpected error code: ${e.message}", expected, e.code)
        }
    }
}
