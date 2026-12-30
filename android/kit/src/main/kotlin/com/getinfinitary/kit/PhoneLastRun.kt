package com.getinfinitary.kit

/**
 * How a run of the app ended, as Android's own exit record says it (docs/sharing.md, "A phone's events"). The app reads
 * the record (`PhoneRunRecord`); this turns its closed list of reasons into the few words an event may carry.
 */
object PhoneLastRun {
    /**
     * One ended run: `id` tells it from every other, `reason` is Android's `ApplicationExitInfo.getReason`, and
     * `sameBuild` is false when another build ran, or when the run never said which.
     */
    class Ended(val id: String, val reason: Int, val sameBuild: Boolean)

    /**
     * The word for the runs that ended since a computer last took one, newest first. Android also starts the app with no
     * window, for a push or the widget, so a crash can lie behind a later run that ended well: the newest failure wins,
     * and only with none does the newest run speak. A run of another build says nothing about this one, so it reads as
     * unknown.
     */
    fun word(ended: List<Ended>, taken: Set<String>): PhoneDiagnosticLastRun {
        val words = ended.filter { it.id !in taken }
            .map { if (it.sameBuild) word(it.reason) else PhoneDiagnosticLastRun.`unknown` }
        return words.firstOrNull { it in FAILURES } ?: words.firstOrNull() ?: PhoneDiagnosticLastRun.`unknown`
    }

    private val FAILURES =
        setOf(PhoneDiagnosticLastRun.`crash`, PhoneDiagnosticLastRun.`native_crash`, PhoneDiagnosticLastRun.`not_responding`)

    /**
     * The kit compiles without Android, so the reasons are `ApplicationExitInfo`'s numbers, which `PhoneRunRecordTest`
     * holds to its constants. A reason a later Android adds reads as other.
     */
    fun word(reason: Int): PhoneDiagnosticLastRun = when (reason) {
        0 -> PhoneDiagnosticLastRun.`unknown`
        4 -> PhoneDiagnosticLastRun.`crash`
        5 -> PhoneDiagnosticLastRun.`native_crash`
        6 -> PhoneDiagnosticLastRun.`not_responding`
        // The app or the person ended it, or Android did as it does with any app: for memory, a permission, an update or
        // while frozen. In order: exit self, low memory, permission change, user requested, user stopped, freezer,
        // package state change, package updated.
        1, 3, 8, 10, 11, 14, 15, 16 -> PhoneDiagnosticLastRun.`fine`
        else -> PhoneDiagnosticLastRun.`other`
    }
}

/**
 * What this run of the app says of itself with each use event: the kind of phone, Android's version as its API level, and
 * how the last run ended. The word stays the same for the whole run, and `onTaken` hears once that a computer took it.
 */
class PhoneRunFacts(
    val androidApi: Int,
    val lastRun: PhoneDiagnosticLastRun,
    private val onTaken: () -> Unit = {},
    val device: () -> PhoneDiagnosticDevice,
) {
    private var told = false

    /** A computer answered an event that said the word. */
    fun taken() {
        if (told) return
        told = true
        onTaken()
    }
}
