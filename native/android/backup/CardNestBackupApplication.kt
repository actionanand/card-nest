package com.actionanand.cardnest.app

import android.app.Activity
import android.app.Application
import android.util.Base64
import com.actionanand.ar.dropboxsync.BackupAuthorization
import com.actionanand.ar.dropboxsync.BackupAuthorizationCoordinator
import com.actionanand.ar.dropboxsync.BiometricResetPolicy
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import io.github.actionanand.ngar.manualbackup.ManualBackupBiometricHost
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import net.zetetic.database.sqlcipher.SQLiteDatabase
import org.json.JSONObject

class CardNestBackupApplication : Application(), ManualBackupBiometricHost {
    private data class Access(
        val owner: Activity,
        val namespace: String,
        val generation: String,
        val token: BackupAuthorization,
    )

    private val coordinator = BackupAuthorizationCoordinator()
    private val biometricPolicy = BiometricResetPolicy(false, allowDropbox = false)
    private var access: Access? = null
    private var epoch = 0L

    override fun onCreate() {
        super.onCreate()
        System.loadLibrary("sqlcipher")
    }

    @Synchronized
    fun revoke(owner: Activity) {
        if (access?.owner != null && access?.owner !== owner) return
        epoch++
        coordinator.revoke()
        access = null
        biometricPolicy.updateEnabled(false)
    }

    @Synchronized
    fun hasAccess(owner: Activity): Boolean = access?.owner === owner

    fun authorize(owner: Activity, namespace: String, pin: String): Boolean {
        val expectedEpoch = synchronized(this) {
            revoke(owner)
            epoch
        }
        val preferences = readSecurityPreferences()
        val storedHash = preferences["security_pin_hash"]
        if (storedHash != null && !matchesPin(pin, storedHash)) return false
        return synchronized(this) {
            if (expectedEpoch != epoch || owner.isFinishing || owner.isDestroyed) return@synchronized false
            access = Access(owner, namespace, UUID.randomUUID().toString(), coordinator.authorize())
            biometricPolicy.updateEnabled(storedHash != null && preferences["security_biometric_unlock"] == "1")
            true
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
        if (access?.namespace == namespace) biometricPolicy else null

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
            if (host.authorize(owner, namespace, call.getString("pin") ?: "")) call.resolve()
            else call.reject("Backup access was denied. Check the application PIN and try again.")
        } catch (_: Exception) {
            call.reject("CardNest security preferences could not be verified.")
        }
    }

    override fun handleOnDestroy() {
        val owner = activity
        if (owner != null) (owner.application as? CardNestBackupApplication)?.revoke(owner)
        super.handleOnDestroy()
    }
}
