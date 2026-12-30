package com.actionanand.cardnest.app.sms

import android.content.SharedPreferences

object SmsScanLifecycle {
  fun initialize(edit: SharedPreferences.Editor, since: Long, parserVersion: Int) {
    edit.putLong("since", since).putLong("cursorDate", since).putLong("cursorId", -1)
      .putBoolean("more", true).putInt("initialScanParserVersion", parserVersion)
  }

  fun begin(prefs: SharedPreferences, historyEnabled: Boolean, parserVersion: Int, now: Long, rescanHistory: Boolean = false) {
    val edit = prefs.edit().putBoolean("cancelled", false)
    val incrementalMore = prefs.getBoolean("incrementalMore", prefs.getBoolean("more", false))
    val activeHistory = (rescanHistory || historyEnabled || prefs.getBoolean("historyExplicit", false)) &&
      prefs.getInt("historyActiveVersion", 0) == parserVersion
    if (!rescanHistory && !incrementalMore && !activeHistory && prefs.getLong("completedAt", 0) > 0) {
      edit.putLong("cursorDate", maxOf(prefs.getLong("since", 0), prefs.getLong("cursorDate", 0) - 2L * 86400000))
        .putLong("cursorId", -1)
    }
    edit.putBoolean("incrementalMore", incrementalMore || !rescanHistory).putBoolean("more", true)
    val upgradeHistory = prefs.getInt("initialScanParserVersion", 0) != parserVersion &&
      SmsPageEngine.startHistory(historyEnabled, prefs.getInt("historicalParserVersion", 0),
        prefs.getInt("historyActiveVersion", 0), parserVersion)
    if (rescanHistory) edit.putBoolean("historyExplicit", true)
    if (!activeHistory && (rescanHistory || upgradeHistory)) {
      if (rescanHistory) edit.putInt("historicalParserVersion", parserVersion - 1)
      edit.putInt("historyActiveVersion", parserVersion)
        .putLong("historyCursorDate", maxOf(prefs.getLong("since", 0), prefs.getLong("retentionSince", 0)))
        .putLong("historyCursorId", -1).putLong("historyEnd", now)
    }
    check(edit.commit()) { "Scan state could not be saved" }
  }

  fun completePage(prefs: SharedPreferences, historyEnabled: Boolean, parserVersion: Int,
    historical: Boolean, progress: SmsPageEngine.Progress, now: Long): Boolean {
    val historyActive = historyEnabled && prefs.getInt("historyActiveVersion", 0) == parserVersion &&
      SmsPageEngine.requiresHistoryRescan(true, prefs.getInt("historicalParserVersion", 0), parserVersion)
    val incrementalPending = if (historical) false else progress.cancelled || progress.more
    val historyPending = historyActive && !SmsPageEngine.historyComplete(historical, progress)
    val more = incrementalPending || historyPending
    val edit = prefs.edit().putInt("scanned", prefs.getInt("scanned", 0) + progress.scanned)
      .putInt("found", prefs.getInt("found", 0) + progress.found)
      .putInt("pages", prefs.getInt("pages", 0) + 1).putBoolean("incrementalMore", incrementalPending)
      .putBoolean("more", more).putString("error", "")
    if (SmsPageEngine.historyComplete(historical, progress)) {
      edit.putInt("historicalParserVersion", parserVersion)
        .remove("historyActiveVersion").remove("historyExplicit").remove("historyCursorDate").remove("historyCursorId").remove("historyEnd")
    }
    if (!historical && !incrementalPending && !progress.cancelled && prefs.contains("initialScanParserVersion")) {
      if (historyEnabled && prefs.getInt("initialScanParserVersion", 0) == parserVersion)
        edit.putInt("historicalParserVersion", parserVersion)
      edit.remove("initialScanParserVersion")
    }
    if (!incrementalPending && !progress.cancelled) edit.putLong("completedAt", now)
    check(edit.commit()) { "Scan state could not be saved" }
    return more
  }
}