package com.actionanand.cardnest.app.sms

import android.content.SharedPreferences
import java.lang.reflect.Proxy
import org.junit.Assert.*
import org.junit.Test

class SmsScanLifecycleTest {
  private val version = SmsTransactionParser.PARSER_VERSION
  private val day = 86400000L
  private val now = 100 * day
  private val complete = SmsPageEngine.Progress(0, 0, false, false)
  private val partial = SmsPageEngine.Progress(2, 1, true, false)
  private val interrupted = SmsPageEngine.Progress(1, 0, false, true)

  private class Preferences {
    val values = mutableMapOf<String, Any>()
    val prefs: SharedPreferences = Proxy.newProxyInstance(
      SharedPreferences::class.java.classLoader, arrayOf(SharedPreferences::class.java),
    ) { _, method, args ->
      val arguments = args ?: emptyArray()
      when (method.name) {
        "contains" -> values.containsKey(arguments[0])
        "getBoolean", "getInt", "getLong", "getString" -> values[arguments[0]] ?: arguments[1]
        "edit" -> editor()
        else -> error("Unexpected preference method: ${method.name}")
      }
    } as SharedPreferences

    private fun editor(): SharedPreferences.Editor {
      val changes = mutableMapOf<String, Any?>()
      lateinit var edit: SharedPreferences.Editor
      edit = Proxy.newProxyInstance(
        SharedPreferences.Editor::class.java.classLoader, arrayOf(SharedPreferences.Editor::class.java),
      ) { _, method, args ->
        val arguments = args ?: emptyArray()
        when (method.name) {
          "putBoolean", "putInt", "putLong", "putString" -> {
            changes[arguments[0] as String] = arguments[1]; edit
          }
          "remove" -> { changes[arguments[0] as String] = null; edit }
          "commit" -> {
            changes.forEach { (key, value) -> if (value == null) values.remove(key) else values[key] = value }
            true
          }
          else -> error("Unexpected editor method: ${method.name}")
        }
      } as SharedPreferences.Editor
      return edit
    }
  }

  @Test fun firstScanMarksCoverageOnlyAfterSuccessfulCompletion() {
    val state = Preferences()
    val prefs = state.prefs
    val edit = prefs.edit()
    SmsScanLifecycle.initialize(edit, now - 30 * day, version)
    assertTrue(edit.commit())
    SmsScanLifecycle.begin(prefs, true, version, now)
    assertFalse(prefs.contains("historyActiveVersion"))
    assertTrue(SmsScanLifecycle.completePage(prefs, true, version, false, partial, now))
    assertEquals(0, prefs.getInt("historicalParserVersion", 0))
    assertTrue(SmsScanLifecycle.completePage(prefs, true, version, false, interrupted, now))
    assertEquals(version, prefs.getInt("initialScanParserVersion", 0))
    assertFalse(SmsScanLifecycle.completePage(prefs, true, version, false, complete, now))
    assertEquals(version, prefs.getInt("historicalParserVersion", 0))
    assertFalse(prefs.contains("initialScanParserVersion"))
    SmsScanLifecycle.begin(prefs, true, version, now + 1)
    assertFalse(prefs.contains("historyActiveVersion"))
  }

  @Test fun disabledInitialScanDoesNotSuppressLaterOptIn() {
    val prefs = Preferences().prefs
    val edit = prefs.edit()
    SmsScanLifecycle.initialize(edit, now - 30 * day, version)
    assertTrue(edit.commit())
    SmsScanLifecycle.begin(prefs, false, version, now)
    assertFalse(SmsScanLifecycle.completePage(prefs, false, version, false, complete, now))
    assertEquals(0, prefs.getInt("historicalParserVersion", 0))
    SmsScanLifecycle.begin(prefs, true, version, now + 1)
    assertEquals(version, prefs.getInt("historyActiveVersion", 0))
  }

  @Test fun parserUpgradeDuringAnIncompleteFirstScanStillSchedulesRecovery() {
    val prefs = Preferences().prefs
    val edit = prefs.edit()
    SmsScanLifecycle.initialize(edit, now - 30 * day, version - 1)
    assertTrue(edit.commit())
    SmsScanLifecycle.begin(prefs, true, version, now)
    assertEquals(version, prefs.getInt("historyActiveVersion", 0))
    assertTrue(SmsScanLifecycle.completePage(prefs, true, version, false, complete, now))
    assertEquals(0, prefs.getInt("historicalParserVersion", 0))
    assertFalse(prefs.contains("initialScanParserVersion"))
    assertFalse(SmsScanLifecycle.completePage(prefs, true, version, true, complete, now))
    assertEquals(version, prefs.getInt("historicalParserVersion", 0))
  }

  @Test fun existingRecoveryResumesWithoutRepeatingOverlapAndThenReturnsToNormal() {
    val prefs = Preferences().prefs
    prefs.edit().putLong("since", day).putLong("retentionSince", 2 * day)
      .putLong("cursorDate", 19 * day).putLong("cursorId", 42).putLong("completedAt", 19 * day)
      .putBoolean("more", false).commit()
    SmsScanLifecycle.begin(prefs, false, version, now)
    assertEquals(17 * day, prefs.getLong("cursorDate", -1))
    assertFalse(prefs.contains("historyActiveVersion"))
    assertFalse(SmsScanLifecycle.completePage(prefs, false, version, false, complete, now))
    assertEquals(0, prefs.getInt("historicalParserVersion", 0))

    prefs.edit().putLong("cursorDate", 19 * day).putLong("cursorId", 42).commit()
    SmsScanLifecycle.begin(prefs, true, version, now + day)
    assertEquals(version, prefs.getInt("historyActiveVersion", 0))
    assertEquals(2 * day, prefs.getLong("historyCursorDate", -1))
    assertTrue(SmsScanLifecycle.completePage(prefs, true, version, false, complete, now))
    prefs.edit().putLong("historyCursorDate", 8 * day).putLong("historyCursorId", 17).commit()
    assertTrue(SmsScanLifecycle.completePage(prefs, true, version, true, partial, now))
    val incrementalCursor = prefs.getLong("cursorDate", -1)
    val recoveryEnd = prefs.getLong("historyEnd", -1)

    SmsScanLifecycle.begin(prefs, true, version, now + 2 * day)
    assertEquals(incrementalCursor, prefs.getLong("cursorDate", -1))
    assertEquals(8 * day, prefs.getLong("historyCursorDate", -1))
    assertEquals(17, prefs.getLong("historyCursorId", -1))
    assertEquals(recoveryEnd, prefs.getLong("historyEnd", -1))
    assertFalse(SmsPageEngine.scanHistory(true, prefs.getInt("historicalParserVersion", 0),
      prefs.getInt("historyActiveVersion", 0), version, prefs.getBoolean("incrementalMore", false)))
    val staged = mutableListOf<Long>()
    val newer = SmsPageEngine.Message(99, 20 * day, "Spent INR 12 on AMEX card ** 54321 on 18/10/26 UTR SYNTHREF1234")
    val incremental = SmsPageEngine.consume(sequenceOf(newer), 2, { false },
      { _, id -> staged.add(id); true },
      { date, id -> prefs.edit().putLong("cursorDate", date).putLong("cursorId", id).commit() })
    assertEquals(listOf(99L), staged)
    assertTrue(SmsScanLifecycle.completePage(prefs, true, version, false, incremental, now))
    assertTrue(SmsPageEngine.scanHistory(true, prefs.getInt("historicalParserVersion", 0),
      prefs.getInt("historyActiveVersion", 0), version, prefs.getBoolean("incrementalMore", true)))
    assertTrue(SmsScanLifecycle.completePage(prefs, true, version, true, interrupted, now))
    assertEquals(0, prefs.getInt("historicalParserVersion", 0))

    SmsScanLifecycle.begin(prefs, false, version, now + 3 * day)
    assertEquals(18 * day, prefs.getLong("cursorDate", -1))
    assertFalse(SmsScanLifecycle.completePage(prefs, false, version, false, complete, now))
    assertEquals(8 * day, prefs.getLong("historyCursorDate", -1))
    SmsScanLifecycle.begin(prefs, true, version, now + 4 * day)
    assertEquals(8 * day, prefs.getLong("historyCursorDate", -1))
    assertEquals(recoveryEnd, prefs.getLong("historyEnd", -1))
    assertTrue(SmsScanLifecycle.completePage(prefs, true, version, false, complete, now))
    assertFalse(SmsScanLifecycle.completePage(prefs, true, version, true, complete, now))
    assertEquals(version, prefs.getInt("historicalParserVersion", 0))
    assertFalse(prefs.contains("historyActiveVersion"))
    val beforeNormal = prefs.getLong("cursorDate", -1)
    SmsScanLifecycle.begin(prefs, true, version, now + 5 * day)
    assertEquals(maxOf(day, beforeNormal - 2 * day), prefs.getLong("cursorDate", -1))
    assertFalse(prefs.contains("historyActiveVersion"))
  }

  @Test fun manualHistoryRescanKeepsIncrementalCursorAndHonorsRetentionAndCancellation() {
    val prefs = Preferences().prefs
    prefs.edit().putLong("since", day).putLong("retentionSince", 2 * day)
      .putLong("cursorDate", 19 * day).putLong("cursorId", 42)
      .putBoolean("incrementalMore", false).putBoolean("more", false)
      .putInt("historicalParserVersion", version - 1).commit()
    SmsScanLifecycle.begin(prefs, false, version, now, rescanHistory = true)
    assertTrue(prefs.getBoolean("historyExplicit", false))
    assertEquals(version, prefs.getInt("historyActiveVersion", 0))
    assertEquals(2 * day, prefs.getLong("historyCursorDate", 0))
    assertEquals(now, prefs.getLong("historyEnd", 0))
    assertEquals(19 * day, prefs.getLong("cursorDate", 0))
    assertEquals(42L, prefs.getLong("cursorId", 0))
    assertFalse(prefs.getBoolean("incrementalMore", true))

    prefs.edit().putLong("historyCursorDate", 9 * day).commit()
    assertTrue(SmsScanLifecycle.completePage(prefs, true, version, true, interrupted, now))
    SmsScanLifecycle.begin(prefs, false, version, now + day, rescanHistory = true)
    assertEquals(9 * day, prefs.getLong("historyCursorDate", 0))
    assertEquals(now, prefs.getLong("historyEnd", 0))
    assertEquals(19 * day, prefs.getLong("cursorDate", 0))
    val recovered = SmsPageEngine.Message(51, 9 * day + 1,
      "FASTag Alert Rs.300 added to HDFC Bank NETC FASTag account 99900000000001 on 2026-11-10 00:26:02.0.")
    val staged = mutableListOf<SmsTransactionParser.Result>()
    val progress = SmsPageEngine.consume(sequenceOf(recovered), 2, { false },
      { event, _ -> staged.add(event); true },
      { date, id -> prefs.edit().putLong("historyCursorDate", date).putLong("historyCursorId", id).commit() })
    assertEquals(SmsTransactionParser.Kind.FASTAG_TOPUP, staged.single().kind)
    assertFalse(SmsScanLifecycle.completePage(prefs, true, version, true, progress, now))
    assertEquals(19 * day, prefs.getLong("cursorDate", 0))
    assertEquals(42L, prefs.getLong("cursorId", 0))
    assertFalse(prefs.contains("historyExplicit"))
    assertEquals(version, prefs.getInt("historicalParserVersion", 0))
  }
}
