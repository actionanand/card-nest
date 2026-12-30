package com.actionanand.cardnest.app

import android.app.Activity
import android.graphics.Bitmap
import android.os.Debug
import android.util.Base64
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.actionanand.ar.dropboxsync.BackupAuthorizationCoordinator
import com.actionanand.ar.dropboxsync.BackupAuthorizationRevoked
import com.actionanand.ar.dropboxsync.BackupFile
import com.actionanand.ar.dropboxsync.DropboxContentHash
import com.actionanand.ar.dropboxsync.DropboxSync
import com.actionanand.ar.dropboxsync.DropboxSyncConfig
import com.actionanand.ar.dropboxsync.FileBackupRemote
import com.actionanand.ar.dropboxsync.SyncResult
import com.actionanand.ar.dropboxsync.ManualBackupFileResult
import com.actionanand.ar.dropboxsync.ManualBackupPasswordConfig
import com.actionanand.ar.dropboxsync.ManualBackupPasswordManager
import com.actionanand.ar.dropboxsync.ManualBackupPasswordState
import com.actionanand.ar.dropboxsync.ManualBackupResult
import com.actionanand.ar.dropboxsync.AuthorizedBackupPasswordResult
import com.actionanand.ar.dropboxsync.RestoreGuard
import com.actionanand.ar.dropboxsync.RestoreMode
import com.actionanand.ar.dropboxsync.SyncError
import com.actionanand.ar.dropboxsync.SyncException
import com.getcapacitor.BridgeActivity
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.Random
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import net.zetetic.database.sqlcipher.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CardNestBackupDeviceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    @Test fun encryptedLedgerRoundTrip() = runBlocking {
        val size = InstrumentationRegistry.getArguments().getString("ledgerMiB")?.toInt() ?: 8
        assertTrue(size in listOf(8, 64, 129, 192))
        withLedger { folder, database, data, _ ->
            val expected = seed(database, size)
            val raw = File(folder, "snapshot.json")
            val token = BackupAuthorizationCoordinator().authorize()
            val password = "Fictional ledger receipt validation password".toCharArray()
            val manager = ManualBackupPasswordManager(context, ManualBackupPasswordConfig(
                datasetNamespace = "cardnest-device-regression",
                maxStoredBytes = CARDNEST_BACKUP_LIMIT,
                maxDecodedBytes = CARDNEST_BACKUP_LIMIT,
                requireEncryptedRestore = true,
            ))
            val state = manager.passwordState() as ManualBackupResult.Success<*>
            if (state.value == ManualBackupPasswordState.NOT_CONFIGURED) {
                assertEquals(AuthorizedBackupPasswordResult.Committed, manager.setPassword(password, password, token))
            }
            val stop = AtomicBoolean()
            var peakPss = 0L
            var peakDisk = 0L
            val sampling = thread(name = "ledger-test-sampling") {
                while (!stop.get()) {
                    peakPss = maxOf(peakPss, Debug.getPss())
                    peakDisk = maxOf(peakDisk, context.cacheDir.walkTopDown()
                        .filter { it.isFile && (it.path.contains(folder.name) ||
                            it.path.contains("ar-manual-files-") || it.path.contains(database.name)) }
                        .sumOf(File::length))
                    Thread.sleep(250)
                }
            }
            try {
                val started = System.nanoTime()
                val snapshot = data.snapshot()
                data.encodeTo(snapshot, raw)
                val originalHash = sha(raw)
                assertTrue(manager.decodeFileForRestore(raw, password, token) is ManualBackupFileResult.Failure)
                val encoded = (manager.encodeFile(raw, token) as ManualBackupFileResult.Success).prepared
                val backupMs = elapsed(started)
                val stored = File(folder, "fixture.bkcn")
                encoded.use { handle -> handle.useFile { it.copyTo(stored) } }
                assertEquals("ARDS", stored.inputStream().use { input ->
                    String(ByteArray(4) { input.read().toByte() }, Charsets.US_ASCII)
                })
                val wrong = manager.decodeFileForRestore(stored, "synthetic wrong password".toCharArray(), token)
                assertTrue(wrong is ManualBackupFileResult.PasswordPrompt || wrong is ManualBackupFileResult.Failure)
                val restoreStarted = System.nanoTime()
                val decoded = (manager.decodeFileForRestore(stored, password, token) as ManualBackupFileResult.Success).prepared
                val clear = File(folder, "restored.json")
                decoded.use { handle -> handle.useFile { it.copyTo(clear) } }
                assertEquals(originalHash, sha(clear))
                withDatabase(database) { it.execSQL("DELETE FROM card_transactions") }
                val current = data.snapshot()
                val incoming = data.decodeFrom(clear)
                data.previewRestore(current, incoming)
                val report = data.applyRestore(incoming, RestoreMode.REPLACE, RestoreGuard {
                    if (it != data.fingerprint(current)) throw SyncException(SyncError.LOCAL_CHANGED)
                })
                val restoreMs = elapsed(restoreStarted)
                assertTrue(report.changed)
                assertFalse(incoming.file!!.exists())
                withDatabase(database) { restored ->
                    restored.rawQuery("SELECT id,payload FROM card_transactions ORDER BY id", emptyArray()).use {
                        var count = 0
                        while (it.moveToNext()) {
                            val id = it.getString(0)
                            val receipts = JSONObject(it.getString(1)).getJSONArray("attachmentIds")
                            if (receipts.length() > 0) {
                                val encodedReceipt = receipts.getString(0).substringAfter(',')
                                assertEquals(expected[id], hash(Base64.decode(encodedReceipt, Base64.DEFAULT)))
                            }
                            count++
                        }
                        assertEquals(10_000, count)
                    }
                    restored.rawQuery("PRAGMA foreign_key_check", emptyArray()).use { assertFalse(it.moveToFirst()) }
                }
                File(context.filesDir, "synthetic-receipt-sha256-" + size + ".tsv").bufferedWriter().use { manifest ->
                    expected.forEach { (id, digest) -> manifest.appendLine("$id\t$digest") }
                }
                Log.i("CardNestBackupTest", listOf(
                    "fixtureMiB=$size", "originalBytes=" + raw.length(), "storedBytes=" + stored.length(),
                    "backupMs=$backupMs", "restoreMs=$restoreMs", "peakPssKiB=$peakPss", "peakStagedBytes=$peakDisk",
                    "payloadSha256=$originalHash", "receipts=" + expected.size,
                    "sampleReceiptSha256=" + expected.values.first(),
                ).joinToString(" "))
            } finally {
                stop.set(true)
                sampling.join()
                password.fill('\u0000')
            }
        }
    }

    @Test fun nativeDropboxUploadsEncryptedFilesAndRestoresReviewedHistory() = runBlocking {
        withLedger { folder, database, data, _ ->
            val remote = LocalDropbox(folder)
            val sync = DropboxSync.initialize(context, DropboxSyncConfig(
                appName = "CardNest",
                managedDirectory = "/cardnest-managed-test-backups",
                backupFilePrefix = "CardNest",
                backupFileExtension = "bkcn",
                storageNamespace = "cardnest-test-" + UUID.randomUUID(),
                passwordProtectionEnabled = true,
                compressionEnabled = true,
                retentionCount = 2,
            ).withEncryptedRestoreRequired(), data, demonstrationRemote = remote)
            val password = "Saffron Clouds 741! Glacier Trail".toCharArray()
            val manualPassword = "CardNest isolated manual cross restore password".toCharArray()
            val token = BackupAuthorizationCoordinator().authorize()
            val manual = ManualBackupPasswordManager(context, ManualBackupPasswordConfig(
                datasetNamespace = "cardnest-cross-restore",
                maxStoredBytes = CARDNEST_BACKUP_LIMIT,
                maxDecodedBytes = CARDNEST_BACKUP_LIMIT,
                requireEncryptedRestore = true,
            ))
            if ((manual.passwordState() as ManualBackupResult.Success<*>).value ==
                ManualBackupPasswordState.NOT_CONFIGURED
            ) {
                assertEquals(AuthorizedBackupPasswordResult.Committed,
                    manual.setPassword(manualPassword, manualPassword, token))
            }
            try {
                // Local demonstration does not launch OAuth or access a network account.
                val activity = withContext(Dispatchers.Main) { Activity() }
                success(sync.connect(activity))
                success(sync.createBackupPassword(password, password))
                withDatabase(database) { it.execSQL("INSERT INTO app_preferences VALUES ('synthetic','backed-up')") }
                success(sync.manualBackup())
                val backup = success(sync.listBackups()).first()
                assertTrue(backup.path.startsWith("/cardnest-managed-test-backups/CardNest-"))
                assertTrue(backup.path.endsWith(".bkcn"))
                assertEquals("ARDS", remote.header(backup))
                withDatabase(database) {
                    it.execSQL("UPDATE app_preferences SET encrypted_value='changed' WHERE key='synthetic'")
                }
                assertTrue(sync.previewRestore(backup, "Incorrect synthetic password".toCharArray()) is SyncResult.Failure)
                val reviewed = success(sync.previewRestore(backup, password))
                assertTrue(success(sync.restore(reviewed, RestoreMode.REPLACE)).changed)
                withDatabase(database) { sql ->
                    sql.rawQuery("SELECT encrypted_value FROM app_preferences WHERE key='synthetic'", emptyArray()).use {
                        assertTrue(it.moveToFirst())
                        assertEquals("backed-up", it.getString(0))
                    }
                }
                // Give the genuine Dropbox archive to the published Manual file decoder.
                val stored = remote.temporaryBackup()
                remote.downloadTo(backup, CARDNEST_BACKUP_LIMIT, stored)
                val decoded = (manual.decodeFileForRestore(stored, password, token) as ManualBackupFileResult.Success).prepared
                val raw = File(folder, "cross-restore.json")
                decoded.use { handle -> handle.useFile { it.copyTo(raw) } }
                withDatabase(database) {
                    it.execSQL("UPDATE app_preferences SET encrypted_value='before-manual' WHERE key='synthetic'")
                }
                val incoming = data.decodeFrom(raw)
                data.previewRestore(data.snapshot(), incoming)
                assertTrue(data.applyRestore(incoming, RestoreMode.REPLACE, RestoreGuard { }).changed)

                // Replace the test provider's existing file with an archive created by Manual Backup.
                withDatabase(database) {
                    it.execSQL("UPDATE app_preferences SET encrypted_value='created-by-manual' WHERE key='synthetic'")
                }
                data.encodeTo(data.snapshot(), raw)
                val manualArchive = (manual.encodeFile(raw, token) as ManualBackupFileResult.Success).prepared
                val upload = remote.temporaryBackup()
                manualArchive.use { handle -> handle.useFile { it.copyTo(upload, overwrite = true) } }
                val manualBackup = remote.replaceIfCurrent(backup, upload)
                withDatabase(database) {
                    it.execSQL("UPDATE app_preferences SET encrypted_value='before-dropbox' WHERE key='synthetic'")
                }
                val manualReview = success(sync.previewRestore(manualBackup, manualPassword))
                assertTrue(success(sync.restore(manualReview, RestoreMode.REPLACE)).changed)
                withDatabase(database) { sql ->
                    sql.compileStatement("SELECT encrypted_value FROM app_preferences WHERE key='synthetic'").use {
                        assertEquals("created-by-manual", it.simpleQueryForString())
                    }
                }
                success(sync.disconnect())
            } finally {
                manualPassword.fill('\u0000')
                password.fill('\u0000')
            }
        }
    }

    private fun <T> success(result: SyncResult<T>): T {
        assertTrue(result.toString(), result is SyncResult.Success<*>)
        return (result as SyncResult.Success<T>).value
    }

    private class LocalDropbox(private val folder: File) : FileBackupRemote {
        private val stored = linkedMapOf<BackupFile, File>()
        override fun temporaryBackup() = File.createTempFile("transfer-", ".bkcn", folder)
        override suspend fun list(): List<BackupFile> = stored.keys.toList()
        override suspend fun download(file: BackupFile, limit: Long): ByteArray =
            error("The native adapter must use the file path.")
        override suspend fun uploadNew(path: String, bytes: ByteArray): BackupFile =
            error("The native adapter must use the file path.")
        override suspend fun downloadTo(file: BackupFile, limit: Long, destination: File) {
            check(file.size <= limit)
            stored.getValue(file).copyTo(destination, overwrite = true)
        }
        override suspend fun uploadNew(path: String, source: File): BackupFile {
            check(stored.keys.none { it.path == path })
            val copy = source.copyTo(temporaryBackup(), overwrite = true)
            val id = UUID.randomUUID().toString()
            val checksum = copy.inputStream().use { DropboxContentHash.of(it) }
            return BackupFile(id, id, path, copy.length(), checksum, System.currentTimeMillis()).also { stored[it] = copy }
        }
        override suspend fun replaceIfCurrent(file: BackupFile, source: File): BackupFile {
            deleteIfCurrent(file)
            return uploadNew(file.path, source)
        }
        override suspend fun deleteIfCurrent(file: BackupFile) {
            check(stored.remove(file)?.delete() == true)
        }
        fun header(file: BackupFile): String = stored.getValue(file).inputStream().use { input ->
            String(ByteArray(4) { input.read().toByte() }, Charsets.US_ASCII)
        }
    }

    @Test fun revocationAndInterveningWriteRejectReviewedRestore() = runBlocking {
        withLedger { folder, database, data, authorization ->
            val receipt = "data:application/octet-stream;base64," + "A".repeat(850_000)
            val payload = JSONObject().put("attachmentIds", JSONArray(listOf(receipt, receipt, receipt)))
            withDatabase(database) {
                it.execSQL("INSERT INTO card_transactions(id,category_id,type,amount_minor,currency_code,transaction_date,payload,created_at,updated_at) " +
                    "VALUES ('wide-row','other','PURCHASE',100,'INR','2026-01-01',?,'fixture','fixture')", arrayOf(payload.toString()))
            }
            val raw = File(folder, "source.json")
            val original = data.snapshot()
            data.encodeTo(original, raw)
            val incoming = data.decodeFrom(raw)
            data.previewRestore(original, incoming)
            withDatabase(database) {
                it.execSQL("INSERT INTO app_preferences(key,encrypted_value) VALUES ('synthetic','changed')")
            }
            val stale = failure {
                data.applyRestore(incoming, RestoreMode.REPLACE, RestoreGuard { })
            }
            assertEquals(SyncError.LOCAL_CHANGED, (stale as SyncException).error)
            val second = data.decodeFrom(raw)
            data.previewRestore(data.snapshot(), second)
            authorization.revoke()
            assertTrue(failure {
                data.applyRestore(second, RestoreMode.REPLACE, RestoreGuard { })
            } is BackupAuthorizationRevoked)
            withDatabase(database) { sql ->
                sql.rawQuery("SELECT encrypted_value FROM app_preferences WHERE key='synthetic'", emptyArray()).use {
                    assertTrue(it.moveToFirst())
                    assertEquals("changed", it.getString(0))
                }
            }
        }
    }

    @Test fun portableWalletLimitAndLegacyCategoryReconciliation() = runBlocking {
        withLedger { folder, database, data, _ ->
            fun insertWallet(id: String, archived: Int, payload: String) = withDatabase(database) { sql ->
                sql.execSQL(
                    "INSERT INTO consumer_wallets(id,provider_id,wallet_kind,archived,payload,created_at,updated_at) VALUES(?,'synthetic','STANDARD',?,?,'now','now')",
                    arrayOf<Any>(id, archived, payload),
                )
            }
            repeat(15) { insertWallet("regular-$it", 0, if (it == 0) "{\"fastagSourceId\":null}" else "{}") }
            insertWallet("fastag", 0, "{\"fastagSourceId\":\"synthetic-tag\"}")
            insertWallet("archived-fastag", 1, "{\"fastagSourceId\":\"archived-tag\"}")
            insertWallet("archived-regular", 1, "{}")
            withDatabase(database) {
                it.execSQL("INSERT INTO categories(id,name,icon,applies_to) VALUES('duplicate-other',' OTHER ','tag','BOTH')")
            }
            val raw = File(folder, "wallets.json")
            data.encodeTo(data.snapshot(), raw)
            val incoming = data.decodeFrom(raw)
            data.previewRestore(data.snapshot(), incoming)
            data.applyRestore(incoming, RestoreMode.REPLACE, RestoreGuard { })
            withDatabase(database) { sql ->
                sql.compileStatement("SELECT COUNT(*) FROM consumer_wallets").use { assertEquals(18L, it.simpleQueryForLong()) }
                sql.compileStatement("SELECT COUNT(*) FROM categories WHERE id='duplicate-other'").use { assertEquals(0L, it.simpleQueryForLong()) }
                sql.compileStatement("SELECT COUNT(*) FROM category_catalog_conflicts").use { assertEquals(1L, it.simpleQueryForLong()) }
            }
            val original = raw.readText()
            val malformed = File(folder, "malformed.json").apply {
                writeText(original.replace("synthetic-tag", ""))
            }
            assertEquals(SyncError.INVALID_BACKUP, (failure { data.decodeFrom(malformed) } as SyncException).error)
            insertWallet("over-limit", 0, "{}")
            assertEquals(SyncError.INVALID_BACKUP, (failure { data.snapshot() } as SyncException).error)
            withDatabase(database) { it.execSQL("DELETE FROM consumer_wallets WHERE id='over-limit'") }
            insertWallet("malformed", 1, "{\"fastagSourceId\":42}")
            assertEquals(SyncError.INVALID_BACKUP, (failure { data.snapshot() } as SyncException).error)
        }
    }

    @Test fun delayedManualCommitRejectsRetiredGeneration() = runBlocking {
        check(context.packageName == "com.actionanand.cardnest.app.backupvalidation")
        val file = context.getDatabasePath("cardnestSQLite.db")
        val created = !file.exists()
        if (created) {
            check(file.parentFile?.let { it.isDirectory || it.mkdirs() } == true)
            SQLiteDatabase.openOrCreateDatabase(file, "", null, null).use { sql ->
                sql.execSQL("CREATE TABLE app_preferences(key TEXT PRIMARY KEY,encrypted_value TEXT NOT NULL)")
            }
        }
        val host = context.applicationContext as CardNestBackupApplication
        val owner = withContext(Dispatchers.Main) { BridgeActivity() }
        host.attachActivity(owner)
        try {
            val original = checkNotNull(host.authorize(owner, "cardnest-test", checkNotNull(host.beginAuthorization(owner, "cardnest-test")), ""))
            val dispatched = CountDownLatch(1)
            val resume = CountDownLatch(1)
            val outcome = AtomicReference<Result<Unit>>()
            val applied = AtomicBoolean(false)
            val operation = thread(name = "cardnest-delayed-restore") {
                dispatched.countDown()
                outcome.set(runCatching {
                    check(resume.await(5, TimeUnit.SECONDS))
                    host.commitManualRestore(owner, original) { applied.set(true) }
                })
            }
            try {
                assertTrue(dispatched.await(5, TimeUnit.SECONDS))
                host.revoke(owner)
                val current = checkNotNull(host.authorize(owner, "cardnest-test", checkNotNull(host.beginAuthorization(owner, "cardnest-test")), ""))
                host.revoke(owner, generation = original)
                assertTrue(host.hasAccess(owner))
                resume.countDown()
                operation.join(5000)
                assertFalse(operation.isAlive)
                assertTrue(outcome.get().exceptionOrNull() is IllegalStateException)
                assertFalse(applied.get())
                host.commitManualRestore(owner, current) { applied.set(true) }
                assertTrue(applied.get())
            } finally {
                resume.countDown()
                operation.join(5000)
            }
        } finally {
            host.detachActivity(owner)
            if (created) SQLiteDatabase.deleteDatabase(file)
        }
    }

    @Test fun staleAuthorizationNeverGrantsOrRevokesNewAccess() = runBlocking {
        check(context.packageName == "com.actionanand.cardnest.app.backupvalidation")
        val file = context.getDatabasePath("cardnestSQLite.db")
        check(!file.exists())
        check(file.parentFile?.let { it.isDirectory || it.mkdirs() } == true)
        SQLiteDatabase.openOrCreateDatabase(file, "", null, null).use { sql ->
            sql.execSQL("CREATE TABLE app_preferences(key TEXT PRIMARY KEY,encrypted_value TEXT NOT NULL)")
            sql.execSQL("INSERT INTO app_preferences VALUES ('security_pin_hash','synthetic-old-hash')")
        }
        val host = context.applicationContext as CardNestBackupApplication
        val owner = withContext(Dispatchers.Main) { BridgeActivity() }
        val successor = withContext(Dispatchers.Main) { BridgeActivity() }
        val namespace = "cardnest-test"
        host.attachActivity(owner)
        fun ticket(activity: BridgeActivity) = checkNotNull(host.beginAuthorization(activity, namespace))
        try {
            val queued = ticket(owner)
            host.revoke(owner)
            assertEquals(null, host.authorize(owner, namespace, queued, "1397") { _, _ ->
                error("A cancelled queued request reached PIN verification")
            })

            val dispatched = CountDownLatch(1)
            val resume = CountDownLatch(1)
            val verifying = ticket(owner)
            val result = AtomicReference<Result<String?>>()
            val operation = thread(name = "cardnest-delayed-pin") {
                result.set(runCatching {
                    host.authorize(owner, namespace, verifying, "1397") { _, oldHash ->
                        assertEquals("synthetic-old-hash", oldHash)
                        dispatched.countDown()
                        check(resume.await(5, TimeUnit.SECONDS))
                        true
                    }
                })
            }
            try {
                assertTrue(dispatched.await(5, TimeUnit.SECONDS))
                host.cancelAuthorization(owner, verifying)
                val changing = checkNotNull(host.beginCredentialChange(owner))
                assertEquals(null, host.beginAuthorization(owner, namespace))
                withDatabase(file) {
                    it.execSQL("UPDATE app_preferences SET encrypted_value='synthetic-new-hash'")
                }
                host.endCredentialChange(owner, changing)

                val obsolete = ticket(owner)
                host.attachActivity(successor)
                assertEquals(null, host.authorize(owner, namespace, obsolete, "1397") { _, _ -> true })
                val current = ticket(successor)
                assertEquals(current, host.authorize(successor, namespace, current, "4821") { pin, hash ->
                    pin == "4821" && hash == "synthetic-new-hash"
                })
                resume.countDown()
                operation.join(5000)
                assertFalse(operation.isAlive)
                assertEquals(null, result.get().getOrThrow())
                host.cancelAuthorization(owner, verifying)
                host.detachActivity(owner)
                assertTrue(host.hasAccess(successor, current))
                assertEquals(null, host.authorize(successor, namespace, current, "4821") { _, _ ->
                    error("A dispatched ticket was reused")
                })
            } finally {
                resume.countDown()
                operation.join(5000)
            }
        } finally {
            host.detachActivity(successor)
            host.detachActivity(owner)
            SQLiteDatabase.deleteDatabase(file)
        }
    }

    @Test fun restoreKeepsLocalSmsAndWarnsBeforeReplacingProtectedCards() = runBlocking {
        withLedger { folder, database, data, _ ->
            withDatabase(database) { sql ->
                sql.execSQL("INSERT INTO credit_cards(id,nickname,issuer_name,last_digits,network,payload,created_at,updated_at) VALUES ('card','Synthetic bank card','Synthetic','4100','VISA','{}','fixture','fixture')")
                sql.execSQL("INSERT INTO card_secrets VALUES ('card','fixture protected number','fixture protected CVV','fixture')")
                sql.execSQL("INSERT INTO card_transactions(id,card_id,category_id,type,amount_minor,currency_code,transaction_date,payload,created_at,updated_at) VALUES ('entry','card','other','PURCHASE',123,'INR','2026-01-01','{}','fixture','fixture')")
                sql.execSQL("INSERT INTO sms_candidates(id,provider_id,event_at,kind,state,payload,transaction_id,updated_at) VALUES ('local-pending','1','2026-01-01','PURCHASE','PENDING','{\\\"local\\\":true}',NULL,'fixture'),('local-imported','2','2026-01-01','PURCHASE','IMPORTED','{}','entry','fixture')")
                sql.execSQL("INSERT INTO sms_reconciliation VALUES ('local-binding','local-imported','entry','IMPORT',123,'fixture')")
                sql.execSQL("INSERT INTO sms_sync_state VALUES ('local-cursor','fixture-position')")
            }
            val original = data.snapshot()
            val raw = File(folder, "local-policy.json")
            data.encodeTo(original, raw)
            val portable = raw.readText()
            assertFalse(portable.contains("local-pending"))
            assertFalse(portable.contains("fixture-position"))
            assertFalse(portable.contains("fixture protected"))
            suspend fun restore(source: File) {
                val current = data.snapshot()
                val review = data.decodeFrom(source)
                assertTrue(data.previewRestore(current, review).details.any { "Re-enter" in it })
                data.applyRestore(review, RestoreMode.REPLACE, RestoreGuard {
                    assertEquals(data.fingerprint(current), it)
                })
            }
            withDatabase(database) { sql ->
                sql.execSQL("CREATE TRIGGER fail_test_restore BEFORE INSERT ON card_transactions BEGIN SELECT RAISE(ABORT,'Synthetic restore failure'); END")
            }
            failure { restore(raw) }
            withDatabase(database) { sql ->
                assertEquals(1L, sql.compileStatement("SELECT COUNT(*) FROM card_secrets").use { it.simpleQueryForLong() })
                assertEquals(1L, sql.compileStatement("SELECT COUNT(*) FROM card_transactions").use { it.simpleQueryForLong() })
                sql.execSQL("DROP TRIGGER fail_test_restore")
            }
            restore(raw)
            withDatabase(database) { sql ->
                assertEquals("entry", sql.compileStatement("SELECT transaction_id FROM sms_candidates WHERE id='local-imported'").use { it.simpleQueryForString() })
            }
            val replaced = File(folder, "replaced-card.json").apply {
                writeText(portable.replace("4100", "6100").replace("\"amount_minor\":123", "\"amount_minor\":777"))
            }
            restore(replaced)
            restore(replaced)
            withDatabase(database) { sql ->
                assertEquals(0L, sql.compileStatement("SELECT COUNT(*) FROM card_secrets").use { it.simpleQueryForLong() })
                assertEquals("fixture-position", sql.compileStatement("SELECT value FROM sms_sync_state WHERE key='local-cursor'").use { it.simpleQueryForString() })
                assertEquals("{\\\"local\\\":true}", sql.compileStatement("SELECT payload FROM sms_candidates WHERE id='local-pending'").use { it.simpleQueryForString() })
                sql.rawQuery("SELECT c.state,c.transaction_id,c.decision,c.payload,r.id,r.target_id,r.decision FROM sms_candidates c JOIN sms_reconciliation r ON r.candidate_id=c.id WHERE c.id='local-imported'", emptyArray()).use { review ->
                    assertTrue(review.moveToFirst())
                    assertEquals("PENDING", review.getString(0))
                    assertTrue(review.isNull(1))
                    assertEquals("RESTORE_REVIEW_REQUIRED", review.getString(2))
                    assertEquals("{}", review.getString(3))
                    assertEquals("local-binding", review.getString(4))
                    assertTrue(review.isNull(5))
                    assertEquals("RESTORE_REVIEW_REQUIRED", review.getString(6))
                    assertFalse(review.moveToNext())
                }
            }
        }
    }

    private suspend fun withLedger(
        exercise: suspend (File, File, CardNestDropboxData, BackupAuthorizationCoordinator) -> Unit,
    ) {
        check(context.packageName == "com.actionanand.cardnest.app.backupvalidation")
        val folder = File(context.cacheDir, "ledger-test-" + UUID.randomUUID()).apply { mkdir() }
        val database = File(folder, folder.name + ".db")
        SQLiteDatabase.openOrCreateDatabase(database, "", null, null).use { sql ->
            val migrations = instrumentation.context.assets.open("cardnest-test-migrations.json")
                .bufferedReader().use { JSONArray(it.readText()) }
            for (index in 0 until migrations.length()) sql.execSQL(migrations.getString(index))
            sql.execSQL("INSERT INTO categories(id,name,icon,applies_to) VALUES ('other','Other','tag','BOTH')")
        }
        val coordinator = BackupAuthorizationCoordinator()
        val access = coordinator.authorize()
        val data = CardNestDropboxData(context, database, 15, 100, { access },
            { token, apply -> token.requireCurrent(); apply() }, {})
        try {
            exercise(folder, database, data, coordinator)
        } finally {
            coordinator.revoke()
            data.retireReviews()
            folder.deleteRecursively()
        }
    }

    private fun seed(database: File, targetMiB: Int): Map<String, String> {
        val random = Random(targetMiB.toLong())
        val expected = linkedMapOf<String, String>()
        val photos = List(8) {
            val pixels = IntArray(320 * 320) { random.nextInt() or -0x1000000 }
            val bitmap = Bitmap.createBitmap(pixels, 320, 320, Bitmap.Config.ARGB_8888)
            val bytes = ByteArrayOutputStream().use { output ->
                bitmap.compress(Bitmap.CompressFormat.JPEG, 83, output)
                output.toByteArray()
            }
            bitmap.recycle()
            "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP) to hash(bytes)
        }
        var remaining = targetMiB * 1024L * 1024 - 4 * 1024 * 1024
        withDatabase(database) { sql ->
            sql.beginTransaction()
            try {
                sql.execSQL("INSERT INTO app_preferences(key,encrypted_value) VALUES ('synthetic-wallet','தமிழ் ₹')")
                sql.execSQL("INSERT INTO category_limits(category_id,limit_minor,updated_at) VALUES ('other',100000,'fixture')")
                for (index in 0 until 10_000) {
                    val id = "synthetic-" + index.toString().padStart(5, '0')
                    val (photo, digest) = photos[index % photos.size]
                    val receipts = JSONArray()
                    if (remaining > 0) {
                        receipts.put(photo)
                        remaining -= photo.length
                        expected[id] = digest
                    }
                    val payload = JSONObject().put("id", id).put("attachmentIds", receipts).put("merchant", "合成取引")
                    sql.execSQL("INSERT INTO card_transactions(id,category_id,type,amount_minor,currency_code,transaction_date,payload,created_at,updated_at) " +
                        "VALUES (?,'other','PURCHASE',100,'INR','2026-01-01',?,'fixture','fixture')", arrayOf(id, payload.toString()))
                }
                sql.setTransactionSuccessful()
            } finally {
                sql.endTransaction()
            }
        }
        return expected
    }

    private fun <T> withDatabase(file: File, run: (SQLiteDatabase) -> T): T =
        SQLiteDatabase.openDatabase(file.absolutePath, "", null, SQLiteDatabase.OPEN_READWRITE, null).use(run)

    private suspend fun failure(run: suspend () -> Unit): Throwable {
        try { run() } catch (error: Throwable) { return error }
        error("Expected the reviewed restore to fail")
    }

    private fun elapsed(started: Long) = (System.nanoTime() - started) / 1_000_000
    private fun hash(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).hex()
    private fun sha(file: File): String = file.inputStream().use { input ->
        val digest = MessageDigest.getInstance("SHA-256")
        val bytes = ByteArray(64 * 1024)
        while (true) {
            val read = input.read(bytes)
            if (read < 0) break
            digest.update(bytes, 0, read)
        }
        digest.digest().hex()
    }
    private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
}
