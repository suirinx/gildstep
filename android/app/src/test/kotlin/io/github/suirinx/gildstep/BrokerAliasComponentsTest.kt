package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.sync.merge.brokerPostingGroups
import io.github.suirinx.gildstep.sync.merge.buildBrokerEconomicFingerprint
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.util.UUID
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

abstract class BrokerAliasFixture {
    protected val ledger = SyncCrypto.sha256Hex(SyncCrypto.randomBytes(32))
    protected val a = SyncCrypto.generateDeviceIdentityKeys()
    protected val b = SyncCrypto.generateDeviceIdentityKeys()

    protected fun operation(
        actor: DeviceIdentityKeys,
        type: String,
        entity: String,
        payload: JsonObject,
        previous: WireLedgerOperation? = null,
        dependencies: Map<String, Long> = emptyMap(),
    ): WireLedgerOperation {
        val seq = (previous?.actorSequence ?: 0L) + 1
        val unsigned = WireLedgerOperation(
            operationId = "op-broker-sync-${UUID.randomUUID()}", ledgerId = ledger, actorId = actor.deviceId, actorSequence = seq,
            dependencies = dependencies, hlc = "2026-03-10T10:00:00Z:000$seq:${actor.deviceId}",
            businessDate = "2026-03-10", opType = type, entityType = "ledger_event", entityId = entity,
            payload = payload, recordedAtUtc = "2026-03-10T10:00:00Z", previousHash = previous?.operationHash ?: "0".repeat(64),
            operationHash = "", actorSignatureB64 = "",
        )
        val hash = SyncCrypto.computeOperationHash(unsigned.toBodyWithoutHashOrSig())
        return unsigned.copy(operationHash = hash, actorSignatureB64 = SyncCrypto.signOperationHash(hash, actor.ed25519SeedRaw))
    }

    protected fun payload(vararg aliases: String, kind: String = "BUY", scaled: Boolean = false) = buildJsonObject {
        put("accountId", "shared")
        put("institutionCode", "ibkr")
        put("externalAccountRef", "U_TEST")
        put("currency", "USD")
        put("brokerOrderId", aliases.first().substringAfter(':'))
        put("brokerAliases", JsonArray(aliases.map { JsonPrimitive(it) }))
        if (kind == "BUY") {
            put("symbol", "AAPL")
            put("market", "US")
            put("quantity", if (scaled) "10.00000000" else "10")
            put("unitPrice", if (scaled) "100.000000" else "100.00")
            put("grossAmount", if (scaled) "1000.00" else "1000")
            put("fee", if (scaled) "0.00" else "0")
            put("tax", if (scaled) "0.00" else "0")
        } else {
            put("grossAmount", if (kind == "DEPOSIT") "100" else "0")
            if (kind == "FEE") put("fee", "5")
        }
    }
}

class BrokerAliasComponentsTest : BrokerAliasFixture() {
    @Test
    fun aliasEditsBridgeAllConcurrentCopiesRegardlessOfOrder() {
        val trade = operation(a, "BUY", "trade", payload("trade:TRD-9"))
        val execution = operation(b, "BUY", "execution", payload("exec:EX-9", "tx:T9", scaled = true))
        val other = operation(b, "BUY", "transaction", payload("tx:T9"), execution)
        val edit = operation(a, "EDIT_NON_ECONOMIC", "trade", buildJsonObject {
            put("brokerAliases", JsonArray(listOf(JsonPrimitive("exec:EX-9"))))
        }, trade)
        val ops = listOf(trade, execution, other, edit)
        for (order in listOf(ops, ops.reversed(), listOf(other, edit, trade, execution))) {
            val group = brokerPostingGroups(order).single()
            assertEquals(setOf(trade.operationId, execution.operationId, other.operationId), group.operationIds.toSet())
            assertEquals(listOf("exec:EX-9", "trade:TRD-9", "tx:T9"), group.aliases)
        }
        assertEquals(buildBrokerEconomicFingerprint(trade), buildBrokerEconomicFingerprint(execution))
        val corrected = execution.copy(payload = JsonObject(execution.payload + ("fee" to JsonPrimitive("1.00"))))
        assertNotEquals(buildBrokerEconomicFingerprint(trade), buildBrokerEconomicFingerprint(corrected))
    }

    @Test
    fun explicitNamespacesAndTypesOverrideTheSameRawId() {
        val trade = operation(a, "BUY", "trade", payload("trade:9991"))
        val execution = operation(b, "BUY", "execution", payload("exec:9991"))
        val deposit = operation(a, "DEPOSIT", "deposit", payload("tx:9991", kind = "DEPOSIT"), trade)
        val fee = operation(b, "FEE", "fee", payload("exec:9991", kind = "FEE"), execution)
        assertEquals(4, brokerPostingGroups(listOf(execution, trade, fee, deposit)).size)
        val sell = operation(a, "SELL", "opposite", payload("exec:9991"), deposit)
        val group = brokerPostingGroups(listOf(execution, fee, sell)).single { it.operationIds.size == 2 }
        assertEquals(setOf(execution.operationId, sell.operationId), group.operationIds.toSet())
        assertNotEquals(buildBrokerEconomicFingerprint(execution), buildBrokerEconomicFingerprint(sell))
    }

    @Test
    fun transitiveObservationSeparatesReplacementFromReversedConcurrentCopies() {
        val trade = operation(a, "BUY", "trade", payload("trade:1", "exec:1"))
        val copy = operation(b, "BUY", "copy", payload("exec:1"))
        val reversal = operation(a, "REVERSAL", "reversal", buildJsonObject { put("reversesEventId", "copy") }, trade,
            mapOf("${b.deviceId}:1" to 1L))
        val marker = operation(b, "EDIT_NON_ECONOMIC", "copy", buildJsonObject { put("note", "reviewed") }, copy,
            mapOf("${a.deviceId}:1" to 2L))
        val replacement = operation(b, "BUY", "replacement", payload("exec:1"), marker)
        val parallel = operation(a, "BUY", "parallel", payload("trade:1"), reversal)
        val ops = listOf(trade, copy, reversal, marker, replacement, parallel)
        for (order in listOf(ops, ops.reversed())) {
            val groups = brokerPostingGroups(order)
            assertEquals(2, groups.size)
            val original = groups.single { it.reversed }
            assertTrue(original.aliases.isEmpty())
            assertEquals(setOf(trade.operationId, copy.operationId), original.operationIds.toSet())
            val current = groups.single { !it.reversed }
            assertEquals(listOf("exec:1", "trade:1"), current.aliases)
            assertEquals(setOf(replacement.operationId, parallel.operationId), current.operationIds.toSet())
        }
    }
}
