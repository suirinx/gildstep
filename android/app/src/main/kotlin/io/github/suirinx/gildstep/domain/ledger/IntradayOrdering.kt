package io.github.suirinx.gildstep.domain.ledger

import java.util.PriorityQueue

data class OrderableOperation(
    val operationId: String,
    val actorId: String,
    val actorEpoch: Int,
    val actorSequence: Long,
    val dependencies: Map<String, Long>,
    val businessDate: String,
    val intradaySequence: Int?,
    val opType: String,
    val operationHash: String,
)

/**
 * Clock-free deterministic intraday total ordering matching `docs/sync-protocol-v1.md §2.4`
 * and `docs/financial-golden-vectors.json` (Gate #23).
 *
 * Order:
 * 1. `businessDate ASC` (`YYYY-MM-DD`)
 * 2. Causal dependency DAG partial order (`dependencies` version vector + same-actor sequence)
 * 3. Optional user-explicit `intradaySequence ASC` (non-null strictly precedes null)
 * 4. Deterministic financial `opType` priority rank (`SPLIT=10 < BUY/DEPOSIT=20 < DIVIDEND=30 < SELL/WITHDRAW=40 < FEE/REVERSAL=50`)
 * 5. Clock-free final tie-breaker: `operationHash ASC`
 */
object IntradayOrdering {

    private val PRIORITY_RANKS: Map<String, Int> = mapOf(
        "CORPORATE_ACTION" to 10,
        "SPLIT" to 10,
        "OPENING_SNAPSHOT" to 20,
        "OPENING_POSITION" to 20,
        "LEGACY_MATCHED" to 20,
        "TRANSFER_EXTERNAL" to 20,
        "DEPOSIT" to 20,
        "BUY" to 20,
        "CONTRIBUTION" to 20,
        "FUND_SUBSCRIBE_PENDING" to 20,
        "FUND_SUBSCRIBE_CONFIRM" to 20,
        "TRANSFER_INTERNAL" to 20,
        "DIVIDEND" to 30,
        "INTEREST" to 30,
        "DRIP" to 30,
        "DIVIDEND_TAX_ADJUSTMENT" to 30,
        "SELL" to 40,
        "WITHDRAW" to 40,
        "REDEMPTION" to 40,
        "REPAYMENT" to 40,
        "FEE" to 50,
        "ADJUSTMENT" to 50,
        "VALUATION" to 50,
        "CALIBRATION" to 50,
        "CALIBRATE_SHARES" to 50,
        "REVERSAL" to 50,
    )

    fun priorityRank(opType: String): Int =
        PRIORITY_RANKS[opType.trim().uppercase()] ?: 50

    fun compareReadyOperations(a: OrderableOperation, b: OrderableOperation): Int {
        val dateCmp = a.businessDate.compareTo(b.businessDate)
        if (dateCmp != 0) return dateCmp

        // Non-null intradaySequence strictly precedes null (strict weak order)
        val seqCmp = when {
            a.intradaySequence != null && b.intradaySequence != null ->
                a.intradaySequence.compareTo(b.intradaySequence)

            a.intradaySequence != null -> -1
            b.intradaySequence != null -> 1
            else -> 0
        }
        if (seqCmp != 0) return seqCmp

        val rankCmp = priorityRank(a.opType).compareTo(priorityRank(b.opType))
        if (rankCmp != 0) return rankCmp

        return a.operationHash.compareTo(b.operationHash)
    }

    /**
     * Sorts operations deterministically across business dates and within each date using
     * Kahn topological sort over causal edges with a [compareReadyOperations] priority queue.
     * Completely independent of wall clocks (`recordedAtUtc`) and network arrival order.
     */
    fun sortDeterministically(operations: List<OrderableOperation>): List<OrderableOperation> {
        if (operations.size <= 1) return operations.toList()

        val byDate = operations.groupBy { it.businessDate }.toSortedMap()
        val result = ArrayList<OrderableOperation>(operations.size)
        for ((_, dayOps) in byDate) {
            result.addAll(sortSingleDay(dayOps))
        }
        return result
    }

    private fun sortSingleDay(dayOps: List<OrderableOperation>): List<OrderableOperation> {
        if (dayOps.size <= 1) return dayOps

        val n = dayOps.size
        val adj = Array(n) { mutableListOf<Int>() }
        val inDegree = IntArray(n)

        for (i in 0 until n) {
            val a = dayOps[i]
            val actorKeyA = "${a.actorId}:${a.actorEpoch}"
            for (j in 0 until n) {
                if (i == j) continue
                val b = dayOps[j]
                val sameActorPredecessor =
                    a.actorId == b.actorId &&
                        a.actorEpoch == b.actorEpoch &&
                        a.actorSequence < b.actorSequence
                val causalDep = (b.dependencies[actorKeyA] ?: 0L) >= a.actorSequence
                if (sameActorPredecessor || causalDep) {
                    adj[i].add(j)
                    inDegree[j] += 1
                }
            }
        }

        val ready = PriorityQueue<Int> { idxA, idxB ->
            compareReadyOperations(dayOps[idxA], dayOps[idxB])
        }
        for (i in 0 until n) {
            if (inDegree[i] == 0) ready.add(i)
        }

        val ordered = ArrayList<OrderableOperation>(n)
        val visited = BooleanArray(n)
        while (ready.isNotEmpty()) {
            val u = ready.poll()!!
            visited[u] = true
            ordered.add(dayOps[u])
            for (v in adj[u]) {
                inDegree[v] -= 1
                if (inDegree[v] == 0) {
                    ready.add(v)
                }
            }
        }

        // Cycle safety fallback (should never occur in valid causal DAGs): emit remaining deterministically
        if (ordered.size < n) {
            val remaining = (0 until n)
                .filterNot { visited[it] }
                .map { dayOps[it] }
                .sortedWith(::compareReadyOperations)
            ordered.addAll(remaining)
        }
        return ordered
    }
}
