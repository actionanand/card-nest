package com.actionanand.cardnest.app.sms

import org.json.JSONObject

/** Streaming boundary shared by ContentResolver scans and JVM failure/recovery tests. */
object SmsPageEngine {
  data class Message(val id: Long, val receivedAt: Long, val body: String)
  data class Progress(val scanned: Int, val found: Int, val more: Boolean, val cancelled: Boolean)
  fun rescanEnabled(config: String): Boolean = try {
    JSONObject(config).optJSONObject("plugins")?.optJSONObject("CardNestSms")
      ?.optBoolean("rescanOnParserUpgrade", false) ?: false
  } catch (_: Exception) { false }
  fun requiresHistoryRescan(enabled: Boolean, savedParserVersion: Int, currentParserVersion: Int): Boolean =
    enabled && savedParserVersion < currentParserVersion
  fun startHistory(enabled: Boolean, completedVersion: Int, activeVersion: Int, currentVersion: Int): Boolean =
    requiresHistoryRescan(enabled, completedVersion, currentVersion) && activeVersion != currentVersion
  fun scanHistory(enabled: Boolean, completedVersion: Int, activeVersion: Int, currentVersion: Int, incrementalMore: Boolean): Boolean =
    !incrementalMore && activeVersion == currentVersion && requiresHistoryRescan(enabled, completedVersion, currentVersion)
  fun historyComplete(historical: Boolean, progress: Progress): Boolean =
    historical && !progress.cancelled && !progress.more
  fun consume(messages: Sequence<Message>, batch: Int, cancelled: () -> Boolean,
    stage: (SmsTransactionParser.Result, Long) -> Boolean, commitCursor: (Long, Long) -> Unit): Progress {
    require(batch in 1..500)
    var scanned = 0
    var found = 0
    for (message in messages.take(batch)) {
      if (cancelled()) return Progress(scanned,found,false,true)
      val parsed = SmsTransactionParser.parse(message.body,message.receivedAt)
      if (parsed != null) {
        check(stage(parsed,message.id)) { "Review queue full" }
        found++
      }
      commitCursor(message.receivedAt,message.id)
      scanned++
    }
    return Progress(scanned,found,scanned == batch,false)
  }
}
