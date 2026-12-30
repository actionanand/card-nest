package com.actionanand.cardnest.app

import android.content.Context
import android.database.Cursor
import android.os.Handler
import android.os.Looper
import android.util.JsonReader
import android.util.JsonToken
import android.util.JsonWriter
import com.actionanand.ar.dropboxsync.BackupAuthorization
import com.actionanand.ar.dropboxsync.FileBackupDataAdapter
import com.actionanand.ar.dropboxsync.RestoreGuard
import com.actionanand.ar.dropboxsync.RestoreMode
import com.actionanand.ar.dropboxsync.RestorePreview
import com.actionanand.ar.dropboxsync.RestoreReport
import com.actionanand.ar.dropboxsync.SyncError
import com.actionanand.ar.dropboxsync.SyncException
import java.io.File
import java.io.FilterOutputStream
import java.io.FilterReader
import java.io.Reader
import java.io.OutputStream
import java.lang.ref.WeakReference
import java.security.DigestOutputStream
import java.security.MessageDigest
import java.util.UUID
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import net.zetetic.database.sqlcipher.SQLiteDatabase
import org.json.JSONObject

internal const val CARDNEST_BACKUP_LIMIT = 256L * 1024 * 1024
private val schema = CardNestBackupSchema

/** Streams the same portable ledger used by the WebView, without moving it through Capacitor. */
internal class CardNestDropboxData(
    context: Context,
    private val databaseFile: File,
    private val maxWallets: Int,
    private val parkingHistoryLimit: Int,
    private val authorization: () -> BackupAuthorization?,
    private val commit: (BackupAuthorization, () -> Unit) -> Unit,
    private val refresh: () -> Unit,
) : FileBackupDataAdapter<CardNestDropboxData.Data> {
    internal data class Counts(val cards: Int, val transactions: Int, val receipts: Int, val rows: Int)
    internal data class Data(
        val file: File?,
        val fingerprint: String,
        val counts: Counts,
        val revision: Long? = null,
    ) {
        var reviewedRevision: Long? = null
        var reviewedAccess: BackupAuthorization? = null
    }

    // FileBackupDataAdapter borrows Maven's decoded file only inside decodeFrom.
    // Keep the host's validated review payload in private, size-bounded staging.
    private val stages = File(context.cacheDir, "cardnest-dropbox-ledger-" + databaseFile.name)
    private val leases = mutableMapOf<File, WeakReference<Data>>()
    private val expiry = Handler(Looper.getMainLooper())
    private val revisionReader by lazy {
        SQLiteDatabase.openDatabase(
            databaseFile.absolutePath,
            "", null, SQLiteDatabase.OPEN_READONLY, null,
        )
    }

    init {
        if (!stages.isDirectory && !stages.mkdirs()) fail(SyncError.STORAGE)
        stages.listFiles()?.filter { it.name.startsWith("ledger-") }?.forEach(File::delete)
    }

    override suspend fun snapshot(): Data = withContext(Dispatchers.IO) {
        val coroutine = coroutineContext
        readTransaction { database ->
            val revision = revision()
            val (digest, counts) = write(database, discard, coroutine)
            Data(null, digest, counts, revision)
        }
    }

    override suspend fun encodeTo(data: Data, destination: File) = withContext(Dispatchers.IO) {
        val coroutine = coroutineContext
        readTransaction { database ->
            if (revision() != data.revision) fail(SyncError.LOCAL_CHANGED)
            val encoded = destination.outputStream().use { write(database, it, coroutine) }
            if (encoded.first != data.fingerprint) fail(SyncError.LOCAL_CHANGED)
        }
    }

    private fun <T> readTransaction(read: (SQLiteDatabase) -> T): T = openDatabase().use { database ->
        database.beginTransactionNonExclusive()
        try {
            read(database).also { database.setTransactionSuccessful() }
        } finally {
            database.endTransaction()
        }
    }

    private fun revision(): Long = revisionReader.rawQuery("PRAGMA data_version", emptyArray()).use {
        if (!it.moveToFirst()) fail(SyncError.STORAGE)
        it.getLong(0)
    }

    override suspend fun decodeFrom(source: File): Data = withContext(Dispatchers.IO) {
        val coroutine = coroutineContext
        if (source.length() !in 1..CARDNEST_BACKUP_LIMIT) fail(SyncError.TOO_LARGE)
        stage { file ->
            try {
                val digest = MessageDigest.getInstance("SHA-256")
                source.inputStream().use { input ->
                    DigestOutputStream(file.outputStream(), digest).use { copy(input, it, coroutine) }
                }
                val counts = openDatabase().use { read(file, it, coroutine) { _, _ -> } }
                Data(file, digest.hex(), counts)
            } catch (error: CancellationException) {
                throw error
            } catch (error: SyncException) {
                throw error
            } catch (_: Exception) {
                fail(SyncError.INVALID_BACKUP)
            }
        }
    }

    override fun validate(data: Data) {
        if (data.file != null && !data.file.isFile) fail(SyncError.INVALID_BACKUP)
    }

    override fun fingerprint(data: Data) = data.fingerprint
    override fun isEmpty(data: Data) = data.counts.rows == 0

    override suspend fun previewRestore(current: Data, incoming: Data): RestorePreview {
        incoming.reviewedRevision = current.revision
        incoming.reviewedAccess = authorization()
        val (cards, transactions, receipts) = incoming.counts
        return RestorePreview(
            summary = "Replace the CardNest data currently stored on this device.",
            details = listOf("$cards cards, $transactions transactions and $receipts receipt references."),
            canMerge = false,
        )
    }

    override suspend fun applyRestore(incoming: Data, mode: RestoreMode, guard: RestoreGuard): RestoreReport =
        withContext(Dispatchers.IO) {
            if (mode != RestoreMode.REPLACE) fail(SyncError.INVALID_SELECTION)
            val access = incoming.reviewedAccess ?: fail(SyncError.SESSION_CHANGED)
            val file = incoming.file ?: fail(SyncError.INVALID_BACKUP)
            access.requireCurrent()
            val coroutine = coroutineContext
            try {
                openDatabase().use { database ->
                    database.setForeignKeyConstraintsEnabled(true)
                    database.beginTransactionNonExclusive()
                    var ended = false
                    try {
                        if (revision() != incoming.reviewedRevision) fail(SyncError.LOCAL_CHANGED)
                        val fingerprint = write(database, discard, coroutine).first
                        guard.check(fingerprint)
                        database.execSQL("PRAGMA defer_foreign_keys = ON")
                        for (table in schema.tables.asReversed()) {
                            coroutine.ensureActive()
                            access.requireCurrent()
                            when (table) {
                                "app_preferences" -> database.execSQL("DELETE FROM app_preferences WHERE NOT (" + schema.localPreferenceSql + ")")
                                "sms_sync_state" -> Unit
                                else -> database.execSQL("DELETE FROM $table")
                            }
                        }
                        read(file, database, coroutine) { table, row ->
                            access.requireCurrent()
                            if (table == "card_secrets" || table == "sms_sync_state" ||
                                table == "app_preferences" && localPreference(row["key"])) return@read
                            sanitize(table, row)
                            val columns = row.keys.joinToString()
                            database.execSQL("INSERT INTO $table ($columns) VALUES (" + slots(row.size) + ")", row.values.toTypedArray())
                        }
                        database.execSQL(schema.parkingRetention, arrayOf(parkingHistoryLimit))
                        schema.reconcileAfterRestore.forEach { database.execSQL(it) }
                        reconcileBackupCategories(database)
                        database.execSQL(schema.markRestored)
                        database.execSQL(
                            "INSERT OR REPLACE INTO app_preferences(key,encrypted_value) VALUES(?,?)",
                            arrayOf(schema.datasetEpoch, UUID.randomUUID().toString()),
                        )
                        database.rawQuery("PRAGMA foreign_key_check", emptyArray()).use {
                            if (it.moveToFirst()) fail(SyncError.INVALID_BACKUP)
                        }
                        guard.check(fingerprint)
                        commit(access) {
                            coroutine.ensureActive()
                            database.setTransactionSuccessful()
                            ended = true
                            database.endTransaction()
                        }
                    } finally {
                        if (!ended) database.endTransaction()
                    }
                }
                refresh()
                RestoreReport(changed = true, summary = "CardNest data restored.")
            } finally {
                release(file)
            }
        }

    private fun openDatabase(): SQLiteDatabase {
        if (!databaseFile.isFile) fail(SyncError.STORAGE)
        return SQLiteDatabase.openDatabase(databaseFile.absolutePath, "", null, SQLiteDatabase.OPEN_READWRITE, null)
    }

    private fun write(database: SQLiteDatabase, output: OutputStream, coroutine: CoroutineContext): Pair<String, Counts> {
        database.rawQuery("PRAGMA user_version", emptyArray()).use {
            if (!it.moveToFirst() || it.getInt(0) != schema.version) fail(SyncError.CAPACITY_OR_ADAPTER)
        }
        val digest = MessageDigest.getInstance("SHA-256")
        val counts = ReceiptChecks(database)
        val target = DigestOutputStream(LimitedOutput(output), digest)
        JsonWriter(target.bufferedWriter(Charsets.UTF_8)).use { writer ->
            writer.beginObject().name("format").value(schema.format).name("version").value(schema.formatVersion.toLong())
            writer.name("databaseVersion").value(schema.version.toLong()).name("tables").beginArray()
            for (table in schema.tables) {
                coroutine.ensureActive()
                writer.beginObject().name("name").value(table).name("rows").beginArray()
                if (table != "card_secrets" && table != "sms_sync_state") {
                    val schemaColumns = columns(database, table)
                    val wideColumn = if (table == "attachments") "private_path" else "payload"
                    val canBeWide = wideColumn in schemaColumns && table != "sms_candidates"
                    val largeValue = "length(CAST($wideColumn AS BLOB)) > 65536"
                    val projection = schemaColumns.keys.joinToString { column ->
                        when {
                            column != wideColumn -> column
                            table == "sms_candidates" -> "NULL AS payload"
                            else -> "CASE WHEN $largeValue THEN NULL ELSE $column END AS $column"
                        }
                    }
                    val wideRow = if (canBeWide) ", CASE WHEN $largeValue THEN rowid END AS backup_wide_row" else ""
                    database.rawQuery("SELECT $projection$wideRow FROM $table ORDER BY rowid", emptyArray()).use { cursor ->
                        while (cursor.moveToNext()) {
                            coroutine.ensureActive()
                            val row = currentRow(cursor)
                            val wide = row.remove("backup_wide_row") as? Long
                            if (wide != null) {
                                // Android's CursorWindow is smaller than a valid row with several JPEGs.
                                database.compileStatement("SELECT $wideColumn FROM $table WHERE rowid=?").use {
                                    it.bindLong(1, wide)
                                    row[wideColumn] = it.simpleQueryForString()
                                }
                            }
                            if (table == "app_preferences" && localPreference(row["key"])) continue
                            sanitize(table, row)
                            counts.accept(table, row)
                            writer.beginObject()
                            for ((column, value) in row) {
                                writer.name(column)
                                when (value) {
                                    null -> writer.nullValue()
                                    is Number -> writer.value(value)
                                    is String -> writer.value(value)
                                    else -> fail(SyncError.INVALID_BACKUP)
                                }
                            }
                            writer.endObject()
                        }
                    }
                }
                writer.endArray().endObject()
            }
            writer.endArray().endObject()
        }
        return digest.hex() to counts.finish(maxWallets)
    }

    private fun read(
        file: File, database: SQLiteDatabase, coroutine: CoroutineContext,
        accept: (String, MutableMap<String, Any?>) -> Unit,
    ): Counts {
        val observed = mutableSetOf<String>()
        val counts = ReceiptChecks(database)
        val input = BoundedReader(file.bufferedReader(Charsets.UTF_8))
        JsonReader(input).use { reader ->
            reader.beginObject()
            if (reader.nextName() != "format" || reader.nextString() != schema.format ||
                reader.nextName() != "version" || reader.nextInt() != schema.formatVersion ||
                reader.nextName() != "databaseVersion") fail(SyncError.INVALID_BACKUP)
            val version = reader.nextInt()
            if (version !in 1..schema.version || reader.nextName() != "tables") fail(SyncError.INVALID_BACKUP)
            reader.beginArray()
            while (reader.hasNext()) {
                coroutine.ensureActive()
                reader.beginObject()
                if (reader.nextName() != "name") fail(SyncError.INVALID_BACKUP)
                val table = reader.nextString()
                if (table !in schema.tables || !observed.add(table) || reader.nextName() != "rows") fail(SyncError.INVALID_BACKUP)
                val allowed = columns(database, table).keys
                reader.beginArray()
                while (reader.hasNext()) {
                    coroutine.ensureActive()
                    input.beginRecord()
                    val row = readRow(reader, allowed)
                    if (version == schema.version && row.keys != allowed) fail(SyncError.INVALID_BACKUP)
                    counts.accept(table, row)
                    accept(table, row)
                }
                reader.endArray()
                reader.endObject()
            }
            reader.endArray()
            reader.endObject()
            if (reader.peek() != JsonToken.END_DOCUMENT ||
                !observed.containsAll(listOf("credit_cards", "card_transactions")) ||
                version == schema.version && observed.size != schema.tables.size) fail(SyncError.INVALID_BACKUP)
        }
        return counts.finish(maxWallets)
    }

    private fun columns(database: SQLiteDatabase, table: String): Map<String, Int> =
        database.rawQuery("PRAGMA table_info($table)", emptyArray()).use { cursor ->
            val name = cursor.getColumnIndexOrThrow("name")
            val key = cursor.getColumnIndexOrThrow("pk")
            buildMap { while (cursor.moveToNext()) put(cursor.getString(name), cursor.getInt(key)) }
        }

    private fun currentRow(cursor: Cursor): MutableMap<String, Any?> = linkedMapOf<String, Any?>().apply {
        for (column in 0 until cursor.columnCount) {
            put(cursor.getColumnName(column), when (cursor.getType(column)) {
                Cursor.FIELD_TYPE_NULL -> null
                Cursor.FIELD_TYPE_INTEGER -> cursor.getLong(column)
                Cursor.FIELD_TYPE_FLOAT -> cursor.getDouble(column)
                Cursor.FIELD_TYPE_STRING -> cursor.getString(column)
                else -> fail(SyncError.INVALID_BACKUP)
            })
        }
    }

    private fun readRow(reader: JsonReader, columns: Set<String>): MutableMap<String, Any?> {
        val row = linkedMapOf<String, Any?>()
        reader.beginObject()
        while (reader.hasNext()) {
            val key = reader.nextName()
            if (key !in columns || row.containsKey(key)) fail(SyncError.INVALID_BACKUP)
            row[key] = when (reader.peek()) {
                JsonToken.NULL -> { reader.nextNull(); null }
                JsonToken.STRING -> reader.nextString()
                JsonToken.NUMBER -> reader.nextString().let { value ->
                    value.toLongOrNull() ?: value.toDouble().also { if (!it.isFinite()) fail(SyncError.INVALID_BACKUP) }
                }
                JsonToken.BOOLEAN -> if (reader.nextBoolean()) 1L else 0L
                else -> fail(SyncError.INVALID_BACKUP)
            }
        }
        reader.endObject()
        if (row.isEmpty()) fail(SyncError.INVALID_BACKUP)
        return row
    }

    private fun localPreference(key: Any?): Boolean =
        key is String && (key in schema.devicePreferences || key.startsWith(schema.localPreferencePrefix))

    private fun sanitize(table: String, row: MutableMap<String, Any?>) {
        if (table == "credit_cards") {
            val card = JSONObject(row["payload"] as String)
            card.remove("encryptedFullNumber")
            card.remove("encryptedCvv")
            row["payload"] = card.toString()
            row["encrypted_full_number"] = null
        }
        if (table == "sms_candidates") {
            row["payload"] = null
            if (!row.containsKey("read_at")) {
                row["read_at"] = if (row["state"] in schema.readSmsStates) row["updated_at"] else null
            }
        }
        if (table == "consumer_wallets") {
            val wallet = JSONObject(row["payload"] as String)
            if (((wallet.opt("fastagSourceId") as? String).orEmpty().isNotEmpty() || wallet.optString("kind") == "UPI_LITE" ||
                    wallet.optString("providerId") == "upi-lite") && wallet.opt("allowMealCouponFunding") == true) {
                row["payload"] = wallet.put("allowMealCouponFunding", false).toString()
            }
        }
    }

    private class ReceiptChecks(private val database: SQLiteDatabase) {
        private var wallets = 0
        private var cards = 0
        private var transactions = 0
        private var receipts = 0
        private var rows = 0
        private val transactionsById = mutableSetOf<String>()
        private val walletParents = mutableMapOf<String, String?>()
        private val attachments = mutableMapOf<String, String>()
        private val receiptHeader = Regex(schema.receiptHeader)
        private val references = mutableListOf<Pair<String, String>>()

        fun accept(table: String, row: Map<String, Any?>) {
            if (table !in listOf("categories", "category_catalog_state", "app_preferences")) rows++
            when (table) {
                "credit_cards" -> cards++
                "consumer_wallets" -> {
                    val payload = row["payload"] as? String ?: fail(SyncError.INVALID_BACKUP)
                    val archived = when (val value = row["archived"]) {
                        0.0 -> "0"
                        1.0 -> "1"
                        else -> value.toString()
                    }
                    database.rawQuery(schema.classifyWallet, arrayOf(archived, payload)).use {
                        if (!it.moveToFirst() || it.getInt(0) < 0) fail(SyncError.INVALID_BACKUP)
                        wallets += it.getInt(0)
                    }
                }
                "attachments" -> {
                    dataUrl(row["private_path"] as? String ?: fail(SyncError.INVALID_BACKUP))
                    val id = row["id"] as? String ?: fail(SyncError.INVALID_BACKUP)
                    val owner = row["transaction_id"] as? String ?: fail(SyncError.INVALID_BACKUP)
                    if (id.isEmpty() || attachments.put(id, owner) != null) fail(SyncError.INVALID_BACKUP)
                }
            }
            if (table != "card_transactions" && table != "consumer_wallet_events") return
            if (table == "card_transactions") {
                transactions++
                transactionsById += row["id"] as? String ?: fail(SyncError.INVALID_BACKUP)
            }
            val payload = JSONObject(row["payload"] as String)
            if (table == "consumer_wallet_events") {
                val id = row["id"] as? String ?: fail(SyncError.INVALID_BACKUP)
                if (id.isEmpty() || walletParents.containsKey(id)) fail(SyncError.INVALID_BACKUP)
                walletParents[id] = (row["reversal_of_event_id"] as? String)?.takeIf(String::isNotEmpty)
                    ?: (payload.opt("reversalOfEventId") as? String)
            }
            if (!payload.has("attachmentIds")) return
            val list = payload.getJSONArray("attachmentIds")
            for (index in 0 until list.length()) {
                val receipt = list.get(index) as? String ?: fail(SyncError.INVALID_BACKUP)
                if (receipt.startsWith("data:") || table == "consumer_wallet_events") dataUrl(receipt)
                else references += receipt to (row["id"] as String)
                receipts++
            }
        }

        fun finish(maxWallets: Int): Counts {
            if (wallets > maxWallets || attachments.values.any { it !in transactionsById } ||
                references.any { (receipt, owner) -> attachments[receipt] != owner }) {
                fail(SyncError.INVALID_BACKUP)
            }
            val visited = mutableSetOf<String>()
            for (id in walletParents.keys) {
                val path = mutableSetOf<String>()
                var event: String? = id
                while (event != null && event in walletParents && event !in visited) {
                    if (!path.add(event)) fail(SyncError.INVALID_BACKUP)
                    event = walletParents[event]
                }
                visited.addAll(path)
            }
            return Counts(cards, transactions, receipts, rows)
        }

        private fun dataUrl(value: String) {
            val comma = value.indexOf(',')
            if (comma < 0 || !receiptHeader.matches(value.substring(0, comma)) ||
                value.length - comma - 1 <= 0 || (value.length - comma - 1) % 4 != 0) fail(SyncError.INVALID_BACKUP)
            for (index in comma + 1 until value.length) {
                val byte = value[index]
                if (!(byte in 'A'..'Z' || byte in 'a'..'z' || byte in '0'..'9' || byte == '+' || byte == '/' ||
                        byte == '=' && index >= value.length - 2)) fail(SyncError.INVALID_BACKUP)
                if (byte == '=' && index == value.length - 2 && value[index + 1] != '=') fail(SyncError.INVALID_BACKUP)
            }
        }
    }

    @Synchronized
    private fun reserve(): File {
        val cutoff = System.currentTimeMillis() - STAGE_LIFETIME
        val expired = leases.filter { (file, lease) -> lease.get() == null || file.lastModified() < cutoff }.keys
        for (file in expired) if (!file.exists() || file.delete()) leases.remove(file)
        if (stages.listFiles().orEmpty().sumOf(File::length) >= 3 * CARDNEST_BACKUP_LIMIT) fail(SyncError.STORAGE)
        return File.createTempFile("ledger-", ".json", stages)
    }

    private fun stage(produce: (File) -> Data): Data {
        val file = reserve()
        return try {
            produce(file).also { data ->
                synchronized(this) { leases[file] = WeakReference(data) }
                expiry.postDelayed({ release(file) }, STAGE_LIFETIME)
            }
        } catch (error: Throwable) {
            file.delete()
            throw error
        }
    }

    @Synchronized
    private fun release(file: File) {
        if (!file.exists() || file.delete()) leases.remove(file)
    }

    @Synchronized
    fun retireReviews() {
        leases.keys.toList().forEach(::release)
    }

    // CardNest permits up to ten 1 MB JPEGs on a row. A decoded envelope
    // can be much larger, but no JSON row may allocate the whole envelope.
    private class BoundedReader(input: Reader) : FilterReader(input) {
        private var remaining = schema.rowCharLimit
        fun beginRecord() { remaining = schema.rowCharLimit }
        override fun read(buffer: CharArray, offset: Int, length: Int): Int {
            if (remaining <= 0) fail(SyncError.INVALID_BACKUP)
            val read = super.read(buffer, offset, minOf(length, remaining))
            if (read > 0) remaining -= read
            return read
        }
    }

    private fun copy(source: java.io.InputStream, target: OutputStream, coroutine: CoroutineContext) {
        val buffer = ByteArray(64 * 1024)
        while (true) {
            coroutine.ensureActive()
            val read = source.read(buffer)
            if (read < 0) return
            target.write(buffer, 0, read)
        }
    }

    private class LimitedOutput(output: OutputStream) : FilterOutputStream(output) {
        private var written = 0L
        override fun write(value: Int) {
            if (++written > CARDNEST_BACKUP_LIMIT) fail(SyncError.TOO_LARGE)
            out.write(value)
        }
        override fun write(bytes: ByteArray, offset: Int, length: Int) {
            written += length
            if (written > CARDNEST_BACKUP_LIMIT) fail(SyncError.TOO_LARGE)
            out.write(bytes, offset, length)
        }
    }

    private companion object {
        const val STAGE_LIFETIME = 20 * 60 * 1000L
        val discard = object : OutputStream() {
            override fun write(value: Int) = Unit
            override fun write(bytes: ByteArray, offset: Int, length: Int) = Unit
        }

        fun slots(count: Int) = List(count) { "?" }.joinToString()
        fun MessageDigest.hex() = digest().joinToString("") { "%02x".format(it) }
        fun fail(error: SyncError): Nothing = throw SyncException(error)
    }
}
