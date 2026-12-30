package com.getinfinitary.kit

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * INF-23334: "how the previous run ended as one of a few fixed words (fine, crash, native crash, not responding, other,
 * unknown), from Android's own exit record".
 */
class PhoneLastRunTest {
    private val failures = mapOf(4 to "crash", 5 to "native_crash", 6 to "not_responding")

    /** Android's reasons to 16 as its reference lists them; a number past them is one a later Android adds. */
    @Test fun everyReasonIsOneFixedWord() {
        val fine = setOf(1, 3, 8, 10, 11, 14, 15, 16)
        for (reason in -1..40) {
            val expected = failures[reason] ?: when (reason) { 0 -> "unknown"; in fine -> "fine"; else -> "other" }
            assertEquals("reason $reason", expected, PhoneLastRun.word(reason).raw)
        }
    }

    /**
     * A crash since a computer last took the word is said and never said twice, whatever background runs came after it.
     * Bounded check: every record of up to four ended runs, each fine, crashed, natively crashed, not responding or of
     * another build, with every set of them already taken.
     */
    @Test fun aFailureSinceTheLastTakenWordIsNeverMissedNorSaidTwice() {
        val kinds = listOf(1 to true, 4 to true, 5 to true, 6 to true, 4 to false)
        for (length in 0..4) for (code in 0 until pow(kinds.size, length)) for (mask in 0 until (1 shl length)) {
            val runs = List(length) { at ->
                val (reason, same) = kinds[code / pow(kinds.size, at) % kinds.size]
                PhoneLastRun.Ended("run-$at", reason, same)
            }
            val taken = runs.indices.filter { mask and (1 shl it) != 0 }.map { "run-$it" }.toSet()
            val left = runs.filterNot { it.id in taken }
            val failed = left.firstOrNull { it.sameBuild && it.reason in failures }
            val expected = when {
                failed != null -> failures.getValue(failed.reason)
                left.isEmpty() || !left.first().sameBuild -> "unknown"
                else -> "fine"
            }
            val said = "${runs.map { it.reason to it.sameBuild }} taken $taken"
            assertEquals(said, expected, PhoneLastRun.word(runs, taken).raw)
        }
    }

    private fun pow(base: Int, exponent: Int): Int = (0 until exponent).fold(1) { product, _ -> product * base }
}
