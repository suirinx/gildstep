package io.github.suirinx.gildstep.update

import android.os.Build
import io.github.suirinx.gildstep.BuildConfig
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.*
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.HttpUrl.Companion.toHttpUrl

internal data class UpdateAsset(val url: String, val size: Long, val digest: String)
internal data class ReleaseInfo(val version: String, val notes: String, val newer: Boolean, val apk: UpdateAsset?)

internal object ReleaseUpdates {
    const val LATEST = "https://api.github.com/repos/suirinx/gildstep/releases/latest"
    private const val MAX_JSON = 256 * 1024
    private const val MAX_APK = 150L * 1024 * 1024
    private val versionFormat = Regex("""(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)""")
    private val client by lazy {
        OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .connectTimeout(10, TimeUnit.SECONDS).readTimeout(25, TimeUnit.SECONDS)
            .callTimeout(5, TimeUnit.MINUTES).build()
    }

    private val SUPPORTED_SPLIT_ABIS = setOf("arm64-v8a", "armeabi-v7a")
    private val digestFormat = Regex("sha256:[a-fA-F0-9]{64}")

    private fun defaultSupportedAbis(): List<String> =
        runCatching { Build.SUPPORTED_ABIS?.toList() }.getOrNull().orEmpty()

    private fun versionParts(version: String): List<Int> {
        require(versionFormat.matches(version))
        return version.split('.').map { it.toInt() }
    }

    fun parse(
        raw: String,
        current: String,
        lab: Boolean,
        supportedAbis: List<String> = defaultSupportedAbis(),
    ): ReleaseInfo {
        require(raw.toByteArray().size <= MAX_JSON)
        val doc = Json.parseToJsonElement(raw).jsonObject
        require(doc["draft"] == JsonPrimitive(false) && doc["prerelease"] == JsonPrimitive(false))
        val tag = doc.getValue("tag_name").jsonPrimitive.content
        require(tag.startsWith("v"))
        val version = tag.drop(1)
        val next = versionParts(version)
        val old = versionParts(current)
        val newer = next.zip(old).firstOrNull { it.first != it.second }?.let { it.first > it.second } ?: false
        val prefix = if (lab) "GildstepLab" else "Gildstep"
        val assets = doc["assets"]?.jsonArray?.map { it.jsonObject }.orEmpty()
        val candidateAbis = supportedAbis.map { it.trim() }.filter { it in SUPPORTED_SPLIT_ABIS }.distinct()
        val candidateNames = candidateAbis.map { abi -> "$prefix-Android-$version-$abi.apk" } +
            "$prefix-Android-$version.apk"
        val selected = candidateNames.firstNotNullOfOrNull { candidateName ->
            val matches = assets.filter { it["name"]?.jsonPrimitive?.content == candidateName }
            if (matches.isEmpty()) null else candidateName to matches.singleOrNull()
        }
        val asset = selected?.let { (name, file) ->
            val obj = file ?: return@let null
            val expected = "https://github.com/suirinx/gildstep/releases/download/$tag/$name"
            val hash = obj["digest"]?.jsonPrimitive?.content ?: return@let null
            val size = obj["size"]?.jsonPrimitive?.longOrNull ?: return@let null
            if (!digestFormat.matches(hash) || size !in 1..MAX_APK ||
                obj["browser_download_url"]?.jsonPrimitive?.content != expected
            ) return@let null
            UpdateAsset(expected, size, hash.substringAfter(':').lowercase())
        }
        val notes = doc["body"]?.jsonPrimitive?.contentOrNull.orEmpty()
            .substringBefore("### Included Artifacts").substringBefore("\n---")
            .replace(Regex("""<!--[\s\S]*?-->"""), "").replace(Regex("""[\p{Cf}\p{Cc}&&[^\n]]"""), "")
            .replace("**", "").replace(Regex("(?m)^#{1,6} +"), "").trim().take(600)
        return ReleaseInfo(version, notes, newer, asset.takeIf { newer })
    }

    private fun <T> get(url: String, limit: Long, read: (InputStream) -> T): T {
        val metadata = url == LATEST
        var target = url.toHttpUrl()
        repeat(5) {
            require(target.isHttps && target.port == 443 && target.username.isEmpty() && target.password.isEmpty())
            require(if (metadata) target.toString() == LATEST else target.host in setOf(
                "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"))
            val request = Request.Builder().url(target)
                .header("User-Agent", "Gildstep/" + BuildConfig.VERSION_NAME)
                .header("Accept", if (metadata) "application/vnd.github+json" else "application/octet-stream").build()
            val call = client.newCall(request)
            if (metadata) call.timeout().timeout(12, TimeUnit.SECONDS)
            call.execute().use { res ->
                if (!metadata && res.isRedirect) {
                    target = requireNotNull(target.resolve(requireNotNull(res.header("Location"))))
                } else {
                    check(res.code == 200)
                    val body = requireNotNull(res.body)
                    require(body.contentLength() <= limit)
                    return read(body.byteStream())
                }
            }
        }
        error("Redirect limit")
    }

    fun checkLatest(): ReleaseInfo = get(LATEST, MAX_JSON.toLong()) { input ->
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            require(out.size() + n <= MAX_JSON)
            out.write(buf, 0, n)
        }
        parse(out.toString("UTF-8"), BuildConfig.VERSION_NAME, BuildConfig.LAB_BUILD)
    }

    fun saveVerified(input: InputStream, asset: UpdateAsset, target: File, progress: (Int) -> Unit) {
        require(asset.size in 1..MAX_APK)
        val tmp = File.createTempFile("update-", ".part", target.parentFile)
        try {
            var count = 0L
            val digest = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(64 * 1024)
            var last = -1
            tmp.outputStream().buffered().use { out ->
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    count += n
                    require(count <= asset.size)
                    digest.update(buf, 0, n)
                    out.write(buf, 0, n)
                    val pct = (100 * count / asset.size).toInt()
                    if (last != pct) { last = pct; progress(pct) }
                }
            }
            check(count == asset.size && digest.digest().hex() == asset.digest)
            check(tmp.renameTo(target))
        } finally {
            tmp.delete()
        }
    }

    private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

    fun verify(file: File, asset: UpdateAsset) {
        check(file.isFile && file.length() == asset.size && asset.size in 1..MAX_APK)
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { stream ->
            val buffer = ByteArray(65536)
            while (true) {
                val count = stream.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        check(digest.digest().hex() == asset.digest)
    }

    fun download(asset: UpdateAsset, target: File, progress: (Int) -> Unit) {
        requireNotNull(target.parentFile).mkdirs()
        get(asset.url, asset.size) { saveVerified(it, asset, target, progress) }
    }
}
