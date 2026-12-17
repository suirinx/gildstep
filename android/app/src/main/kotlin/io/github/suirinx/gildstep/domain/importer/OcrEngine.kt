package io.github.suirinx.gildstep.domain.importer

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import java.io.Closeable
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

data class OcrRecognitionResult(
    val fullText: String,
    val lines: List<String>,
    val engineName: String,
)

interface OfflineOcrBackend {
    val isInitialized: Boolean
    suspend fun recognizeBitmap(bitmap: Bitmap): OcrRecognitionResult
    suspend fun recognizeBitmapAndRecycle(bitmap: Bitmap): OcrRecognitionResult {
        return try {
            recognizeBitmap(bitmap)
        } finally {
            if (!bitmap.isRecycled) runCatching { bitmap.recycle() }
        }
    }
    suspend fun recognizeUri(context: Context, imageUri: Uri): OcrRecognitionResult
    fun close()
}

/**
 * Lazy-initialized, 100% Zero-GMS offline Chinese + English OCR engine powered by
 * bundled `com.google.mlkit:text-recognition-chinese`.
 *
 * CRITICAL PERF RULE: The ML Kit recognizer client is NEVER instantiated on app startup;
 * it is created lazily on the first explicit OCR request so Android cold start stays `<= 2.5s`.
 */
class MlKitLazyChineseOcrBackend : OfflineOcrBackend, Closeable {

    @Volatile
    private var clientRef: TextRecognizer? = null

    override val isInitialized: Boolean
        get() = clientRef != null

    private fun getOrCreateClient(): TextRecognizer {
        clientRef?.let { return it }
        return synchronized(this) {
            clientRef ?: TextRecognition.getClient(
                ChineseTextRecognizerOptions.Builder().build(),
            ).also { clientRef = it }
        }
    }

    override suspend fun recognizeBitmap(bitmap: Bitmap): OcrRecognitionResult = withContext(Dispatchers.Default) {
        val image = InputImage.fromBitmap(bitmap, 0)
        recognizeInputImage(image, recycleAfterSettle = null)
    }

    override suspend fun recognizeBitmapAndRecycle(bitmap: Bitmap): OcrRecognitionResult = withContext(Dispatchers.Default) {
        val image = try {
            InputImage.fromBitmap(bitmap, 0)
        } catch (t: Throwable) {
            if (!bitmap.isRecycled) runCatching { bitmap.recycle() }
            throw t
        }
        recognizeInputImage(image, recycleAfterSettle = bitmap)
    }

    override suspend fun recognizeUri(context: Context, imageUri: Uri): OcrRecognitionResult = withContext(Dispatchers.IO) {
        val image = InputImage.fromFilePath(context, imageUri)
        recognizeInputImage(image, recycleAfterSettle = null)
    }

    private suspend fun recognizeInputImage(
        image: InputImage,
        recycleAfterSettle: Bitmap?,
    ): OcrRecognitionResult =
        suspendCancellableCoroutine { cont ->
            val client = getOrCreateClient()
            val task = client.process(image)
            task.addOnSuccessListener { visionText ->
                if (cont.isActive) {
                    val lines = visionText.textBlocks
                        .flatMap { block -> block.lines.map { it.text.trim() } }
                        .filter { it.isNotEmpty() }
                    cont.resume(
                        OcrRecognitionResult(
                            fullText = visionText.text,
                            lines = lines,
                            engineName = "mlkit-bundled-zh-offline",
                        ),
                    )
                }
            }
            task.addOnFailureListener { exc ->
                if (cont.isActive) {
                    cont.resumeWithException(exc)
                }
            }
            if (recycleAfterSettle != null) {
                // Recycle bitmap strictly AFTER ML Kit native task completes, even if coroutine was cancelled
                task.addOnCompleteListener {
                    if (!recycleAfterSettle.isRecycled) {
                        runCatching { recycleAfterSettle.recycle() }
                    }
                }
            }
        }

    override fun close() {
        synchronized(this) {
            clientRef?.close()
            clientRef = null
        }
    }
}

/**
 * Optional L2 vision-model enhancement hook (local Ollama / BYOK) strictly opt-in and
 * cancellable upon app lock (AI Redline #5).
 */
interface OptionalVisionEnhancer {
    suspend fun enhanceOcrText(rawOcrText: String): String
}

class OcrEngine(
    private val backend: OfflineOcrBackend = MlKitLazyChineseOcrBackend(),
    private val optionalVisionEnhancer: OptionalVisionEnhancer? = null,
) {
    val isOfflineModelLoaded: Boolean
        get() = backend.isInitialized

    suspend fun recognizeRawText(bitmap: Bitmap): OcrRecognitionResult =
        backend.recognizeBitmap(bitmap)

    suspend fun recognizeRawTextAndRecycle(bitmap: Bitmap): OcrRecognitionResult =
        backend.recognizeBitmapAndRecycle(bitmap)

    suspend fun recognizeAndParseBitmap(
        bitmap: Bitmap,
        defaultDateIso: String,
        useOptionalEnhancer: Boolean = false,
    ): OcrBrokerParseOutput {
        val recognized = backend.recognizeBitmap(bitmap)
        return parseRecognizedText(recognized.fullText, defaultDateIso, useOptionalEnhancer)
    }

    suspend fun recognizeAndParseUri(
        context: Context,
        imageUri: Uri,
        defaultDateIso: String,
        useOptionalEnhancer: Boolean = false,
    ): OcrBrokerParseOutput {
        val recognized = backend.recognizeUri(context, imageUri)
        return parseRecognizedText(recognized.fullText, defaultDateIso, useOptionalEnhancer)
    }

    suspend fun parseRecognizedText(
        rawText: String,
        defaultDateIso: String,
        useOptionalEnhancer: Boolean = false,
    ): OcrBrokerParseOutput {
        val textToParse = if (useOptionalEnhancer && optionalVisionEnhancer != null) {
            optionalVisionEnhancer.enhanceOcrText(rawText)
        } else {
            rawText
        }
        return OcrBrokerParser.parseOcrText(textToParse, defaultDateIso)
    }

    fun release() {
        backend.close()
    }
}
