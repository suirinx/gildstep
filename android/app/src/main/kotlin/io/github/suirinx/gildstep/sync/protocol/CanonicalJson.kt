package io.github.suirinx.gildstep.sync.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Deterministic canonical JSON serializer matching Desktop `canonicalJsonStringify`:
 * - Recursively sorts all object keys lexicographically (UTF-16 code unit order)
 * - Compact output (no insignificant whitespace)
 * - Preserves `null` values explicitly when present in a `JsonObject`
 */
object CanonicalJson {

    private val compactJson = Json {
        encodeDefaults = true
        explicitNulls = true
    }

    fun stringify(element: JsonElement): String {
        val sb = StringBuilder()
        appendCanonical(sb, element)
        return sb.toString()
    }

    fun stringifyRawJson(rawJson: String): String {
        val el = compactJson.parseToJsonElement(rawJson)
        return stringify(el)
    }

    private fun appendCanonical(sb: StringBuilder, el: JsonElement) {
        when (el) {
            is JsonNull -> sb.append("null")
            is JsonPrimitive -> sb.append(el.toString())
            is JsonArray -> {
                sb.append('[')
                el.forEachIndexed { idx, child ->
                    if (idx > 0) sb.append(',')
                    appendCanonical(sb, child)
                }
                sb.append(']')
            }
            is JsonObject -> {
                sb.append('{')
                val sortedKeys = el.keys.sorted()
                sortedKeys.forEachIndexed { idx, key ->
                    if (idx > 0) sb.append(',')
                    sb.append(JsonPrimitive(key).toString())
                    sb.append(':')
                    appendCanonical(sb, el.getValue(key))
                }
                sb.append('}')
            }
        }
    }
}
