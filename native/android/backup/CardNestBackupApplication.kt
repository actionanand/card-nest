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
    private data class AuthorizationRequest(val owner: Activity, val id: String, var dispatched: Boolean = false)

    private var pending: AuthorizationRequest? = null
    private val credentialChanges = mutableMapOf<String, Activity>()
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

    @Synchronized
    fun revoke(owner: Activity, release: Boolean = false, generation: String? = null) {
        if (generation != null && (access?.owner !== owner || access?.generation != generation)) return
        if (pending?.owner === owner && generation == null) pending = null
        if (access?.owner != null && access?.owner !== owner) return
        if (currentActivity?.get()?.let { it !== owner } == true) return
        val hadAccess = access != null
        coordinator.revoke()
        access = null
        if (!release) unattendedBackup = false
        manualBiometrics.updateEnabled(false)
        dropboxBiometrics.updateEnabled(false)
        if (hadAccess) {
            dropboxRegistry.revokeDropboxAccess(namespace)
            dropboxData.retireReviews()
        }
    }

    @Synchronized
    fun beginAuthorization(owner: Activity, namespace: String): String? {
        if (namespace != this.namespace || credentialChanges.isNotEmpty() ||
            currentActivity?.get() !== owner ||
            owner.isFinishing || owner.isDestroyed) return null
        revoke(owner)
        val id = UUID.randomUUID().toString()
        pending = AuthorizationRequest(owner, id)
        return id
    }

    @Synchronized
    fun cancelAuthorization(owner: Activity, request: String? = null) {
        if (pending?.owner === owner && (request == null || pending?.id == request)) pending = null
        if (request != null && access?.owner === owner && access?.generation == request) {
            revoke(owner, generation = request)
        }
    }

    @Synchronized
    fun beginCredentialChange(owner: Activity): String? {
        if (currentActivity?.get() !== owner || owner.isFinishing || owner.isDestroyed) return null
        revoke(owner)
        return UUID.randomUUID().toString().also { credentialChanges[it] = owner }
    }

    @Synchronized
    fun endCredentialChange(owner: Activity, id: String) {
        if (credentialChanges[id] === owner) credentialChanges.remove(id)
    }

    @Synchronized
    fun <T> commitRestore(token: BackupAuthorization, commit: () -> T): T {
        token.requireCurrent()
        return commit()
    }

    @Synchronized
    fun attachActivity(owner: BridgeActivity) {
        val previous = currentActivity?.get()
        if (previous !== owner && previous != null) revoke(previous)
        currentActivity = WeakReference(owner)
    }

    @Synchronized
    fun detachActivity(owner: BridgeActivity) {
        revoke(owner)
        if (currentActivity?.get() === owner) currentActivity = null
        if (credentialChanges.containsValue(owner)) owner.bridge.execute {
            // Capacitor drains queued SQLite writes before its plugin thread exits.
            // Retire an orphaned credential fence only after those writes finish.
            val pluginThread = Thread.currentThread()
            Thread({
                pluginThread.join()
                synchronized(this) { credentialChanges.values.removeAll { it === owner } }
            }, "cardnest-backup-credential-fence").start()
        }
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
    fun hasAccess(owner: Activity, generation: String? = null): Boolean =
        access?.let { it.owner === owner && (generation == null || it.generation == generation) } == true

    @Synchronized
    internal fun <T> commitManualRestore(owner: Activity, generation: String, commit: () -> T): T {
        val grant = access
        check(grant != null && grant.owner === owner && grant.generation == generation &&
            !owner.isFinishing && !owner.isDestroyed)
        return commitRestore(grant.token, commit)
    }

    internal fun authorize(
        owner: Activity, namespace: String, requestId: String, pin: String,
        verify: (String, String) -> Boolean = ::matchesPin,
    ): String? {
        val request = synchronized(this) {
            pending?.takeIf { it.id == requestId && it.owner === owner &&
                !it.dispatched && namespace == this.namespace }?.also { it.dispatched = true }
        } ?: return null
        try {
            val preferences = readSecurityPreferences()
            val storedHash = preferences["security_pin_hash"]
            if (storedHash != null && !verify(pin, storedHash)) return null
            if (preferences != readSecurityPreferences()) return null
            return synchronized(this) {
                if (pending !== request || credentialChanges.isNotEmpty() ||
                    owner.isFinishing || owner.isDestroyed ||
                    currentActivity?.get() !== owner) return@synchronized null
                access = Access(owner, namespace, request.id, coordinator.authorize())
                unattendedBackup = storedHash == null
                val biometrics = storedHash != null && preferences["security_biometric_unlock"] == "1"
                manualBiometrics.updateEnabled(biometrics)
                dropboxBiometrics.updateEnabled(biometrics)
                request.id
            }
        } finally {
            synchronized(this) { if (pending === request) pending = null }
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
            val request = call.getString("request") ?: return call.reject("Backup access expired.", "cancelled")
            val generation = host.authorize(owner, namespace, request, call.getString("pin") ?: "")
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
