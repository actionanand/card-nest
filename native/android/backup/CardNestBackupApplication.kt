package com.actionanand.cardnest.app

import android.app.Activity
import android.util.Base64
import com.actionanand.ar.dropboxsync.BackupAuthorization
import com.actionanand.ar.dropboxsync.BackupAuthorizationCoordinator
import com.actionanand.ar.dropboxsync.BiometricResetPolicy
import com.actionanand.ar.dropboxsync.BackupOperationOptions
import com.actionanand.ar.dropboxsync.BackupSchedule
import com.actionanand.ar.dropboxsync.BackupFrequency
import com.actionanand.ar.dropboxsync.BackupNetwork
import com.actionanand.ar.dropboxsync.DropboxSync
import com.actionanand.ar.dropboxsync.DropboxSyncConfig
import com.actionanand.ar.dropboxsync.RetentionScope
import com.actionanand.ar.dropboxsync.PasswordPolicy
import com.getcapacitor.BridgeActivity
import com.getcapacitor.JSObject
import com.getcapacitor.community.database.sqlite.CapacitorSQLitePlugin
import java.lang.ref.WeakReference
import io.github.actionanand.ngar.dropboxsync.DropboxBiometricResetHost
import io.github.actionanand.ngar.dropboxsync.DropboxSyncApplication
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import io.github.actionanand.ngar.manualbackup.ManualBackupBiometricHost
import java.security.MessageDigest
import java.time.DayOfWeek
import java.time.LocalTime
import java.util.UUID
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import net.zetetic.database.sqlcipher.SQLiteDatabase
import org.json.JSONObject

class CardNestBackupApplication : DropboxSyncApplication(), ManualBackupBiometricHost, DropboxBiometricResetHost {
    private data class Access(
        val owner: Activity,
        val namespace: String,
        val generation: String,
        val token: BackupAuthorization,
    )

    private val coordinator = BackupAuthorizationCoordinator()
    private val manualBiometrics = BiometricResetPolicy(false, allowDropbox = false)
    private val dropboxBiometrics = BiometricResetPolicy(false, allowManual = false)
    private lateinit var namespace: String
    private lateinit var dropboxData: CardNestDropboxData
    @Volatile private var unattendedBackup = false
    @Volatile private var access: Access? = null
    private var epoch = 0L
    @Volatile private var currentActivity: WeakReference<BridgeActivity>? = null

    override fun onCreate() {
        super.onCreate()
        System.loadLibrary("sqlcipher")
        val root = assets.open("capacitor.config.json").bufferedReader().use { JSONObject(it.readText()) }
        val config = root.getJSONObject("plugins").getJSONObject("CardNestBackupHost")
        namespace = config.getString("namespace")
        val appKey = config.optString("appKey")
        val enabled = config.getBoolean("enabled") && appKey.isNotEmpty()
        val schedule = config.getJSONObject("initialSchedule")
        val native = DropboxSyncConfig(
            appName = config.getString("appName"),
            appKey = if (enabled) appKey else "",
            enabled = enabled,
            managedDirectory = config.getString("directory"),
            storageNamespace = namespace,
            backupFilePrefix = config.getString("prefix"),
            backupFileExtension = config.getString("extension"),
            passwordProtectionEnabled = config.getBoolean("passwordProtection"),
            compressionEnabled = config.getBoolean("compressionEnabled"),
            retentionCount = config.getInt("retentionCount"),
            retentionScope = RetentionScope.valueOf(config.getString("retentionScope").replace('-', '_').uppercase()),
            initialSchedule = BackupSchedule(
                frequency = BackupFrequency.valueOf(schedule.getString("frequency").uppercase()),
                time = LocalTime.parse(schedule.getString("time")),
                weekday = DayOfWeek.of(schedule.getInt("weekday")),
                network = BackupNetwork.valueOf(schedule.getString("network").uppercase()),
            ),
            maxBackupBytes = CARDNEST_BACKUP_LIMIT,
            maxDecodedBackupBytes = CARDNEST_BACKUP_LIMIT,
        ).withEncryptedRestoreRequired(config.getBoolean("requireEncryptedRestore"))
        dropboxData = CardNestDropboxData(
            this, getDatabasePath("cardnestSQLite.db"),
            config.getInt("maxWallets"), config.getInt("parkingHistoryLimit"),
            { dropboxBackupAuthorization(namespace) }, ::commitRestore, ::refreshRestoredDataset,
        )
        val rules = config.getJSONObject("passwordPolicy")
        val sync = DropboxSync.initializeWithPasswordPolicy(applicationContext, native, dropboxData, PasswordPolicy(
            minimumLength = rules.getInt("minimumLength"),
            maximumLength = rules.getInt("maximumLength"),
            rejectWeakPasswords = rules.getBoolean("rejectWeakPasswords"),
        ))
        if (enabled) {
            unattendedBackup = runCatching { readSecurityPreferences()["security_pin_hash"] == null }.getOrDefault(false)
        }
        sync.configureOperations(BackupOperationOptions(
            allowBackgroundRestore = false,
            isAuthorized = { access != null || unattendedBackup },
            manageNotificationPermission = true,
        ))
        dropboxRegistry.register(sync, allowRestore = enabled, allowPasswordReset = enabled)
    }

    fun revoke(owner: Activity, release: Boolean = false, generation: String? = null) {
        val revoked = synchronized(this) {
            if (access?.owner != null && access?.owner !== owner) return
            if (generation != null && access?.generation != generation) return
            val hadAccess = access != null
            epoch++
            coordinator.revoke()
            access = null
            if (!release) unattendedBackup = false
            manualBiometrics.updateEnabled(false)
            dropboxBiometrics.updateEnabled(false)
            hadAccess
        }
        if (revoked) {
            dropboxRegistry.revokeDropboxAccess(namespace)
            dropboxData.retireReviews()
        }
    }

    @Synchronized
    fun <T> commitRestore(token: BackupAuthorization, commit: () -> T): T {
        token.requireCurrent()
        return commit()
    }

    fun attachActivity(owner: BridgeActivity) {
        currentActivity = WeakReference(owner)
    }

    fun refreshRestoredDataset() {
        val owner = currentActivity?.get() ?: return
        owner.runOnUiThread {
            if (owner.isDestroyed || owner.isFinishing) return@runOnUiThread
            owner.bridge?.webView?.evaluateJavascript(
                "window.dispatchEvent(new Event('cardnest:dataset-restored'))",
                null,
            )
        }
    }

    @Synchronized
    fun hasAccess(owner: Activity): Boolean = access?.owner === owner

    @Synchronized
    internal fun <T> commitManualRestore(owner: Activity, generation: String, commit: () -> T): T {
        val grant = access
        check(grant != null && grant.owner === owner && grant.generation == generation &&
            !owner.isFinishing && !owner.isDestroyed)
        return commitRestore(grant.token, commit)
    }

    fun authorize(owner: Activity, namespace: String, pin: String): String? {
        revoke(owner)
        val expectedEpoch = synchronized(this) { epoch }
        val preferences = readSecurityPreferences()
        val storedHash = preferences["security_pin_hash"]
        if (storedHash != null && !matchesPin(pin, storedHash)) return null
        return synchronized(this) {
            if (expectedEpoch != epoch || owner.isFinishing || owner.isDestroyed) return@synchronized null
            val generation = UUID.randomUUID().toString()
            access = Access(owner, namespace, generation, coordinator.authorize())
            unattendedBackup = storedHash == null
            val biometrics = storedHash != null && preferences["security_biometric_unlock"] == "1"
            manualBiometrics.updateEnabled(biometrics)
            dropboxBiometrics.updateEnabled(biometrics)
            generation
        }
    }

    @Synchronized
    override fun manualBackupAccessGeneration(namespace: String): String? =
        access?.takeIf { it.namespace == namespace }?.generation

    @Synchronized
    override fun manualBackupAuthorization(namespace: String): BackupAuthorization? =
        access?.takeIf { it.namespace == namespace }?.token

    @Synchronized
    override fun manualBackupBiometricPolicy(namespace: String): BiometricResetPolicy? =
        if (access?.namespace == namespace) manualBiometrics else null

    @Synchronized
    override fun dropboxBackupAuthorization(namespace: String): BackupAuthorization? =
        access?.takeIf { it.namespace == namespace }?.token

    @Synchronized
    override fun dropboxBiometricResetPolicy(namespace: String): BiometricResetPolicy? =
        if (access?.namespace == namespace) dropboxBiometrics else null

    private fun readSecurityPreferences(): Map<String, String> {
        val path = getDatabasePath("cardnestSQLite.db").absolutePath
        val preferences = mutableMapOf<String, String>()
        SQLiteDatabase.openDatabase(path, "", null, SQLiteDatabase.OPEN_READONLY, null).use { database ->
            database.rawQuery(
                "SELECT key, encrypted_value FROM app_preferences WHERE key IN (?, ?)",
                arrayOf("security_pin_hash", "security_biometric_unlock"),
            ).use { rows ->
                while (rows.moveToNext()) preferences[rows.getString(0)] = rows.getString(1)
            }
        }
        return preferences
    }

    private fun matchesPin(pin: String, stored: String): Boolean {
        if (!pin.matches(Regex("[0-9]{4,8}"))) return false
        val credential = JSONObject(stored)
        if (credential.getInt("version") != 1 || credential.getInt("iterations") != 210_000) return false
        val salt = Base64.decode(credential.getString("salt"), Base64.DEFAULT)
        val expected = Base64.decode(credential.getString("hash"), Base64.DEFAULT)
        if (salt.size != 16 || expected.size != 32) return false
        val parameters = PBEKeySpec(pin.toCharArray(), salt, credential.getInt("iterations"), 256)
        return try {
            val actual = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                .generateSecret(parameters).encoded
            MessageDigest.isEqual(actual, expected)
        } finally {
            parameters.clearPassword()
        }
    }
}

@CapacitorPlugin(name = "CardNestBackupHost")
class CardNestBackupHostPlugin : Plugin() {
    @PluginMethod
    fun authorize(call: PluginCall) {
        val owner = activity ?: return call.reject("CardNest is unavailable.")
        val host = owner.application as? CardNestBackupApplication
            ?: return call.reject("CardNest backup host is unavailable.")
        val namespace = call.getString("namespace")
        val configuredNamespace = config.getString("namespace")
        if (namespace == null || namespace != configuredNamespace) {
            call.reject("The backup dataset is unavailable.")
            return
        }
        try {
            val generation = host.authorize(owner, namespace, call.getString("pin") ?: "")
            if (generation != null) call.resolve(JSObject().put("generation", generation))
            else call.reject("Backup access was denied. Check the application PIN and try again.")
        } catch (_: Exception) {
            call.reject("CardNest security preferences could not be verified.")
        }
    }

    @PluginMethod
    fun commitRestore(call: PluginCall) {
        val owner = activity ?: return call.reject("CardNest is unavailable.")
        val host = owner.application as? CardNestBackupApplication
            ?: return call.reject("CardNest backup host is unavailable.")
        val generation = call.getString("generation") ?: return call.reject("Restore access expired.")
        val sqlite = bridge.getPlugin("CapacitorSQLite")?.instance as? CapacitorSQLitePlugin
            ?: return call.reject("CardNest SQLite is unavailable.")
        try {
            host.commitManualRestore(owner, generation) {
                // Capacitor dispatches both plugins on its SQLite call thread. Commit
                // the existing transaction while holding the same monitor as revocation.
                call.data.put("database", "cardnest")
                sqlite.commitTransaction(call)
            }
        } catch (_: IllegalStateException) {
            call.reject("Restore access expired.", "cancelled")
        }
    }

    override fun handleOnDestroy() {
        val owner = activity
        if (owner != null) (owner.application as? CardNestBackupApplication)?.revoke(owner, release = true)
        super.handleOnDestroy()
    }
}
