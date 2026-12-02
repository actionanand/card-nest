package com.actionanand.cardnest.app.sms

import android.Manifest
import android.app.job.*
import android.content.*
import android.content.pm.PackageManager
import android.os.PersistableBundle
import android.provider.Telephony
import androidx.core.content.ContextCompat
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

object SmsDiscovery {
  const val JOB_ID = 8041
  private val lock = Any()
  private fun rescanEnabled(context: Context): Boolean = try {
    val config = context.assets.open("capacitor.config.json").bufferedReader().use { it.readText() }
    SmsPageEngine.rescanEnabled(config)
  } catch (_: Exception) { false }

  fun begin(context: Context) = synchronized(lock) {
    val prefs = settings(context)
    if (!prefs.getBoolean("enabled",false) || !permitted(context)) throw SecurityException("SMS access unavailable")
    val edit = prefs.edit().putBoolean("cancelled", false)
    val incrementalMore = prefs.getBoolean("incrementalMore", prefs.getBoolean("more", false))
    if (!incrementalMore && prefs.getLong("completedAt", 0) > 0) {
      edit.putLong("cursorDate", maxOf(prefs.getLong("since", 0), prefs.getLong("cursorDate", 0) - 2L * 86400000)).putLong("cursorId", -1)
    }
    edit.putBoolean("incrementalMore", true).putBoolean("more", true)
    if (SmsPageEngine.startHistory(rescanEnabled(context), prefs.getInt("historicalParserVersion", 0),
      prefs.getInt("historyActiveVersion", 0), SmsTransactionParser.PARSER_VERSION)) {
      edit.putInt("historyActiveVersion", SmsTransactionParser.PARSER_VERSION)
        .putLong("historyCursorDate", maxOf(prefs.getLong("since", 0), prefs.getLong("retentionSince", 0)))
        .putLong("historyCursorId", -1).putLong("historyEnd", System.currentTimeMillis())
    }
    check(edit.commit()) { "Scan state could not be saved" }
  }
  fun clear(context: Context) = synchronized(lock) {
    settings(context).edit().clear().commit()
    (context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler).cancel(JOB_ID)
    SmsQueue(context).use { it.writableDatabase.delete("queue", null, null); it.destroyKey() }
  }
  fun prune(context: Context, cutoff: String) = synchronized(lock) {
    val since = LocalDate.parse(cutoff).atStartOfDay(ZoneId.of("Asia/Kolkata")).toInstant().toEpochMilli()
    SmsQueue(context).use { it.prune(cutoff) }
    check(settings(context).edit().putLong("retentionSince", since).commit()) { "Retention state could not be saved" }
  }
  fun settings(context: Context) = context.getSharedPreferences("sms-discovery", Context.MODE_PRIVATE)
  fun permitted(context: Context) = listOf(Manifest.permission.READ_SMS,Manifest.permission.RECEIVE_SMS).all {
    ContextCompat.checkSelfPermission(context,it) == PackageManager.PERMISSION_GRANTED
  }
  fun schedule(context: Context) {
    if (!settings(context).getBoolean("enabled", false) || !permitted(context)) return
    val job = JobInfo.Builder(JOB_ID, ComponentName(context, SmsScanJob::class.java))
      .setOverrideDeadline(1000).setPersisted(true).setExtras(PersistableBundle()).build()
    (context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler).schedule(job)
  }
  /** One bounded page, serialized against foreground, receiver and job retries. */
  fun page(context: Context): Boolean = synchronized(lock) {
    val prefs = settings(context)
    if (!prefs.getBoolean("enabled", false) || !permitted(context)) throw SecurityException("SMS access unavailable")
    val batch = prefs.getInt("batch", 200).coerceIn(1, 500)
    val historyActive = rescanEnabled(context) && prefs.getInt("historyActiveVersion", 0) == SmsTransactionParser.PARSER_VERSION &&
      SmsPageEngine.requiresHistoryRescan(true, prefs.getInt("historicalParserVersion", 0), SmsTransactionParser.PARSER_VERSION)
    val historical = SmsPageEngine.scanHistory(rescanEnabled(context), prefs.getInt("historicalParserVersion", 0),
      prefs.getInt("historyActiveVersion", 0), SmsTransactionParser.PARSER_VERSION,
      prefs.getBoolean("incrementalMore", prefs.getBoolean("more", false)))
    val cutoff = maxOf(prefs.getLong("since", 0), prefs.getLong("retentionSince", 0))
    val savedDate = if (historical) prefs.getLong("historyCursorDate", cutoff) else prefs.getLong("cursorDate", prefs.getLong("since", 0))
    val date = if (historical) maxOf(savedDate, cutoff) else savedDate
    val id = if (historical && date != savedDate) -1 else prefs.getLong(if (historical) "historyCursorId" else "cursorId", -1)
    val end = if (historical) prefs.getLong("historyEnd", Long.MAX_VALUE) else Long.MAX_VALUE
    val uri = Telephony.Sms.Inbox.CONTENT_URI
    var progress = SmsPageEngine.Progress(0,0,false,false)
    SmsQueue(context).use { queue ->
      context.contentResolver.query(uri, arrayOf("_id", "date", "body"),
        "(date > ? OR (date = ? AND _id > ?)) AND date <= ?", arrayOf(date.toString(), date.toString(), id.toString(), end.toString()), "date ASC, _id ASC LIMIT $batch")
        ?.use { cursor ->
          val messages = sequence { while (cursor.moveToNext()) yield(SmsPageEngine.Message(cursor.getLong(0),cursor.getLong(1),cursor.getString(2) ?: "")) }
          progress = SmsPageEngine.consume(messages,batch,
            { !prefs.getBoolean("enabled",false) || prefs.getBoolean("cancelled",false) || !permitted(context) },
            { parsed,providerId -> queue.stage(parsed,providerId.toString()) },
            { received,providerId -> if (!prefs.edit().putLong(if (historical) "historyCursorDate" else "cursorDate",received).putLong(if (historical) "historyCursorId" else "cursorId",providerId).commit()) error("Cursor could not be saved") })
        } ?: throw IllegalStateException("SMS provider query unavailable")
    }
    val incrementalPending = if (historical) false else progress.cancelled || progress.more
    val historyPending = historyActive && !SmsPageEngine.historyComplete(historical, progress)
    val more = incrementalPending || historyPending
    val edit = prefs.edit().putInt("scanned", prefs.getInt("scanned", 0) + progress.scanned).putInt("found", prefs.getInt("found", 0) + progress.found)
      .putInt("pages", prefs.getInt("pages", 0) + 1).putBoolean("incrementalMore", incrementalPending).putBoolean("more", more)
      .putString("error", "")
    if (SmsPageEngine.historyComplete(historical, progress)) {
      edit.putInt("historicalParserVersion", SmsTransactionParser.PARSER_VERSION)
        .remove("historyActiveVersion").remove("historyCursorDate").remove("historyCursorId").remove("historyEnd")
    }
    if (!incrementalPending && !progress.cancelled) edit.putLong("completedAt", System.currentTimeMillis())
    check(edit.commit()) { "Scan state could not be saved" }
    more
  }
}

class SmsScanJob : JobService() {
  private val stopped = AtomicBoolean(false)
  override fun onStartJob(params: JobParameters): Boolean {
    stopped.set(false)
    Executors.newSingleThreadExecutor().also { executor -> executor.execute {
      var retry = false
      try {
        SmsDiscovery.begin(this)
        // Bound a job invocation. Further work is rescheduled without an active WebView.
        var more = true
        repeat(10) { if (!stopped.get() && more) more = SmsDiscovery.page(this) }
        retry = more && !stopped.get()
      } catch (_: SecurityException) {
        SmsDiscovery.settings(this).edit().putString("error", "SMS permission revoked or denied").apply()
      } catch (_: Exception) {
        SmsDiscovery.settings(this).edit().putString("error", "Scan interrupted; retry after reviewing queued items").apply()
        retry = true
      } finally { jobFinished(params, retry); executor.shutdown() }
    } }
    return true
  }
  override fun onStopJob(params: JobParameters): Boolean { stopped.set(true); return true }
}

class SmsReceivedReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == Telephony.Sms.Intents.SMS_RECEIVED_ACTION) SmsDiscovery.schedule(context)
  }
}

class SmsRestartReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action in listOf(Intent.ACTION_BOOT_COMPLETED,Intent.ACTION_MY_PACKAGE_REPLACED,Intent.ACTION_USER_UNLOCKED)) SmsDiscovery.schedule(context)
  }
}
