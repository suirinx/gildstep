package io.github.suirinx.gildstep.broker

import java.io.IOException
import okhttp3.RequestBody
import okio.BufferedSink

/** OkHttp can otherwise replay a 503 with Retry-After: 0, even with connection retries disabled. */
internal fun RequestBody.oneShotOrderBody(): RequestBody = object : RequestBody() {
    override fun isOneShot() = true
    override fun contentLength() = this@oneShotOrderBody.contentLength()
    override fun contentType() = this@oneShotOrderBody.contentType()
    override fun writeTo(sink: BufferedSink) = this@oneShotOrderBody.writeTo(sink)
}

internal fun unknownOrderOutcome(cause: Throwable? = null): Nothing = throw BrokerApiException(
    errorCode = "UNVERIFIED_RECONCILE_REQUIRED",
    message = "Order status is unknown. Check the broker before placing another order.",
    cause = cause,
)

/** Only wrap the dispatch, keeping validation and read-only errors separate. */
internal inline fun <T> brokerDispatch(isMutation: Boolean, call: () -> T): T = try {
    call()
} catch (e: IOException) {
    if (isMutation) unknownOrderOutcome(e)
    throw e
} catch (e: BrokerApiException) {
    if (isMutation && e.httpStatus !in setOf(401, 403, 429)) unknownOrderOutcome(e)
    throw e
}
