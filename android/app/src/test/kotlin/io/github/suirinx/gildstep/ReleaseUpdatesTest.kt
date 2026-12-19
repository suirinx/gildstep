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
}
