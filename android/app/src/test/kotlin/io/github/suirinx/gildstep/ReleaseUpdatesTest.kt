package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.update.*
import java.io.File
import java.security.MessageDigest
import org.junit.Assert.*
import org.junit.Test

class ReleaseUpdatesTest {
    private val bytes = byteArrayOf(1, 3, 7, 42)
    private val hash = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    private val name = "Gildstep-Android-1.10.0.apk"
    private val url = "https://github.com/suirinx/gildstep/releases/download/v1.10.0/$name"
    private val doc = """{"tag_name":"v1.10.0","draft":false,"prerelease":false,"body":"**Changes**\n---\nextra",
        "assets":[{"name":"$name","browser_download_url":"$url","size":4,"digest":"sha256:$hash"}]}"""

    @Test fun stableOnlyAndNumericOrder() {
        val info = ReleaseUpdates.parse(doc, "1.9.9", false)
        assertEquals("Changes", info.notes)
        assertEquals(url, info.apk?.url)
        for (current in listOf("1.10.0", "1.11.0", "2.0.0")) {
            val old = ReleaseUpdates.parse(doc, current, false)
            assertFalse(old.newer)
            assertNull(old.apk)
        }
        for (bad in listOf(doc.replace("false", "true"), doc.replace("1.10.0", "1.10.0-rc.1"),
            doc.replace("1.10.0", "01.10.0"), doc.replace("1.10.0", "1.0"), "x".repeat(300000))) {
            assertTrue(runCatching { ReleaseUpdates.parse(bad, "1.1.0", false) }.isFailure)
        }
    }

    @Test fun editionsDoNotMixAndWrongAssetsStayUnavailable() {
        assertNull(ReleaseUpdates.parse(doc, "1.0.0", true).apk)
        assertNotNull(ReleaseUpdates.parse(doc.replace("Gildstep-", "GildstepLab-"), "1.0.0", true).apk)
        for (bad in listOf(doc.replace("github.com","example.org"), doc.replace("/v1.10.0/", "/v1.0.0/"),
            doc.replace(hash, "invalid"), doc.replace(":4,", ":0,"), doc.replace(":4,", ":999999999,"))) {
            assertNull(ReleaseUpdates.parse(bad, "1.0.0", false).apk)
        }
    }

    @Test fun truncatedCorruptOrOversizeFilesNeverReplaceVerifiedFile() {
        val dir = kotlin.io.path.createTempDirectory("gs-update-test").toFile()
        val file = File(dir, "test.apk")
        try {
            val asset = UpdateAsset(url, bytes.size.toLong(), hash)
            ReleaseUpdates.saveVerified(bytes.inputStream(), asset, file) {}
            ReleaseUpdates.verify(file, asset)
            for (bad in listOf(bytes.copyOf(2), bytes.copyOf(5), bytes.reversedArray())) {
                assertTrue(runCatching { ReleaseUpdates.saveVerified(bad.inputStream(), asset, file) {} }.isFailure)
                assertArrayEquals(bytes, file.readBytes())
                assertEquals(1, dir.listFiles()?.size)
            }
            file.writeBytes(bytes.reversedArray())
            assertTrue(runCatching { ReleaseUpdates.verify(file, asset) }.isFailure)
        } finally { file.delete(); dir.delete() }
    }

    @Test fun selectsPreferredAbiAssetAndFallsBackToUniversal() {
        val arm64Bytes = byteArrayOf(11, 22, 33, 44, 55)
        val arm32Bytes = byteArrayOf(66, 77, 88)
        val arm64Hash = MessageDigest.getInstance("SHA-256").digest(arm64Bytes).joinToString("") { "%02x".format(it) }
        val arm32Hash = MessageDigest.getInstance("SHA-256").digest(arm32Bytes).joinToString("") { "%02x".format(it) }
        val arm64Name = "Gildstep-Android-1.10.0-arm64-v8a.apk"
        val arm32Name = "Gildstep-Android-1.10.0-armeabi-v7a.apk"
        val arm64Url = "https://github.com/suirinx/gildstep/releases/download/v1.10.0/$arm64Name"
        val arm32Url = "https://github.com/suirinx/gildstep/releases/download/v1.10.0/$arm32Name"

        val multiAbiDoc = """{"tag_name":"v1.10.0","draft":false,"prerelease":false,"body":"ABI Splits",
            "assets":[
                {"name":"$name","browser_download_url":"$url","size":4,"digest":"sha256:$hash"},
                {"name":"$arm32Name","browser_download_url":"$arm32Url","size":3,"digest":"sha256:$arm32Hash"},
                {"name":"$arm64Name","browser_download_url":"$arm64Url","size":5,"digest":"sha256:$arm64Hash"}
            ]}"""

        // (a) arm64-v8a picks -arm64-v8a.apk when present
        val arm64Info = ReleaseUpdates.parse(multiAbiDoc, "1.1.0", lab = false, supportedAbis = listOf("arm64-v8a", "armeabi-v7a"))
        assertTrue(arm64Info.newer)
        assertEquals(arm64Url, arm64Info.apk?.url)
        assertEquals(arm64Hash, arm64Info.apk?.digest)
        assertEquals(5L, arm64Info.apk?.size)

        // (b) armeabi-v7a picks -armeabi-v7a.apk when present
        val arm32Info = ReleaseUpdates.parse(multiAbiDoc, "1.1.0", lab = false, supportedAbis = listOf("armeabi-v7a"))
        assertEquals(arm32Url, arm32Info.apk?.url)
        assertEquals(arm32Hash, arm32Info.apk?.digest)
        assertEquals(3L, arm32Info.apk?.size)

        // (c) falls back to universal when ABI-specific asset is absent (older release or x86_64)
        val fallbackArm64 = ReleaseUpdates.parse(doc, "1.1.0", lab = false, supportedAbis = listOf("arm64-v8a", "armeabi-v7a"))
        assertEquals(url, fallbackArm64.apk?.url)
        assertEquals(hash, fallbackArm64.apk?.digest)
        val fallbackX86 = ReleaseUpdates.parse(multiAbiDoc, "1.1.0", lab = false, supportedAbis = listOf("x86_64"))
        assertEquals(url, fallbackX86.apk?.url)

        // Lab edition resolves ABI-specific GildstepLab asset and never mixes with release prefix
        val labMultiAbiDoc = multiAbiDoc.replace("Gildstep-", "GildstepLab-")
        val labArm64 = ReleaseUpdates.parse(labMultiAbiDoc, "1.1.0", lab = true, supportedAbis = listOf("arm64-v8a"))
        assertEquals(arm64Url.replace("Gildstep-", "GildstepLab-"), labArm64.apk?.url)
        assertNull(ReleaseUpdates.parse(multiAbiDoc, "1.1.0", lab = true, supportedAbis = listOf("arm64-v8a")).apk)

        // (d) mismatched digest, mismatched URL, or invalid size on matching ABI asset fails closed (never falls back!)
        val badDigestDoc = multiAbiDoc.replace(arm64Hash, "deadbeef")
        assertNull(ReleaseUpdates.parse(badDigestDoc, "1.1.0", lab = false, supportedAbis = listOf("arm64-v8a")).apk)
        val badUrlDoc = multiAbiDoc.replace(arm64Url, "https://evil.example.com/$arm64Name")
        assertNull(ReleaseUpdates.parse(badUrlDoc, "1.1.0", lab = false, supportedAbis = listOf("arm64-v8a")).apk)
        val badSizeDoc = multiAbiDoc.replace("\"size\":5", "\"size\":0")
        assertNull(ReleaseUpdates.parse(badSizeDoc, "1.1.0", lab = false, supportedAbis = listOf("arm64-v8a")).apk)
    }
}
