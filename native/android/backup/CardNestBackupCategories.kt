package com.actionanand.cardnest.app

import android.database.Cursor
import com.actionanand.cardnest.app.CardNestBackupSchema.CategorySql as Sql
import com.actionanand.ar.dropboxsync.SyncError
import com.actionanand.ar.dropboxsync.SyncException
import java.text.Normalizer
import java.time.Instant
import java.util.Locale
import net.zetetic.database.sqlcipher.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject

private val registry by lazy { JSONObject(CardNestBackupSchema.categories) }
private val categorySpace = Regex("[\\u0009-\\u000d\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+")

private fun normalizedCategoryName(name: String): String =
    Normalizer.normalize(name, Normalizer.Form.NFKC).replace(categorySpace, " ").trim(' ')
        .lowercase(Locale.forLanguageTag("en-IN"))

/** Applies the versioned CardNest catalog rules within the restore transaction. */
internal fun reconcileBackupCategories(database: SQLiteDatabase) {
    fun scalar(statement: String): String? = database.rawQuery(statement, emptyArray()).use {
        if (it.moveToFirst()) it.getString(0) else null
    }

    val marker = scalar(Sql.version)
    val version = marker?.trim()?.toDoubleOrNull() ?: if (marker == null) 1.0 else Double.NaN
    if (!version.isFinite() || version < 1 || version > 9007199254740991.0 ||
        version != version.toLong().toDouble()) throw SyncException(SyncError.INVALID_BACKUP)
    val registryVersion = registry.getInt("version")
    if (marker != null && version >= registryVersion) return
    val fresh = scalar(Sql.initial) == "PENDING"
    val rows = database.rawQuery(Sql.categories, emptyArray()).use { cursor ->
        buildList { while (cursor.moveToNext()) add(cursor.readObject()) }.toMutableList()
    }
    val deleted = database.rawQuery(Sql.states, emptyArray()).use { cursor ->
        buildSet {
            while (cursor.moveToNext()) {
                if (cursor.getInt(cursor.getColumnIndexOrThrow("deleted")) != 0)
                    add(cursor.getString(cursor.getColumnIndexOrThrow("canonical_id")))
            }
        }
    }
    val definitions = registry.getJSONArray("categories")
    for (index in 0 until definitions.length()) {
        val definition = definitions.getJSONObject(index)
        val id = definition.getString("id")
        if (id in deleted) continue
        val name = definition.getString("name")
        val aliases = definition.getJSONArray("aliases")
        val names = buildSet {
            add(normalizedCategoryName(name))
            for (alias in 0 until aliases.length()) add(normalizedCategoryName(aliases.getString(alias)))
        }
        val equivalents = rows.filter { normalizedCategoryName(it.getString("name")) in names }
        val chosen = rows.find { it.getString("id") == id } ?: equivalents.firstOrNull()
        val retained = when {
            chosen != null -> {
                val keptId = chosen.getString("id")
                for (duplicate in equivalents) {
                    val from = duplicate.getString("id")
                    if (from == keptId) continue
                    var retainedBudget = false
                    val budgets = database.rawQuery(Sql.budgets, arrayOf(keptId, from)).use { cursor ->
                        JSONArray().also { array ->
                            while (cursor.moveToNext()) {
                                val budget = cursor.readObject()
                                if (budget.getString("category_id") == keptId) retainedBudget = true
                                array.put(budget)
                            }
                        }
                    }
                    val details = JSONObject()
                        .put("retained", chosen)
                        .put("merged", duplicate)
                        .put("budgets", budgets)
                        .put("strategy", CardNestBackupSchema.categoryConflictStrategy)
                    database.execSQL(Sql.conflict, arrayOf("$id:$from", keptId, details.toString(), Instant.now().toString()))
                    if (!retainedBudget) database.execSQL(Sql.moveBudget, arrayOf(keptId, from))
                    database.execSQL(Sql.moveTransaction, arrayOf(keptId, keptId, from))
                    database.execSQL(Sql.moveRule, arrayOf(keptId, from))
                    database.execSQL(Sql.moveDraft, arrayOf(keptId, from))
                    database.execSQL(Sql.moveState, arrayOf(keptId, from))
                    database.execSQL(Sql.remove, arrayOf(from))
                    rows.remove(duplicate)
                }
                if (normalizedCategoryName(chosen.getString("name")) in names) {
                    database.execSQL(Sql.rename, arrayOf(name, keptId))
                    chosen.put("name", name)
                }
                keptId
            }
            fresh || definition.getInt("introduced") > version -> {
                val icon = definition.getString("icon")
                val colour = definition.getString("colour")
                val appliesTo = definition.getString("appliesTo")
                database.execSQL(Sql.add, arrayOf(id, name, icon, colour, appliesTo))
                rows.add(JSONObject().put("id", id).put("name", name).put("icon", icon)
                    .put("colour", colour).put("applies_to", appliesTo).put("archived", 0))
                id
            }
            else -> null
        }
        database.execSQL(Sql.upsertState, arrayOf<Any?>(id, retained, if (retained == null) 1 else 0))
    }
    database.execSQL(Sql.saveVersion, arrayOf(registryVersion.toString()))
}

private fun Cursor.readObject(): JSONObject = JSONObject().also { row ->
    for (index in 0 until columnCount) {
        val value = when (getType(index)) {
            Cursor.FIELD_TYPE_NULL -> JSONObject.NULL
            Cursor.FIELD_TYPE_INTEGER -> getLong(index)
            Cursor.FIELD_TYPE_FLOAT -> getDouble(index)
            else -> getString(index)
        }
        row.put(getColumnName(index), value)
    }
}
