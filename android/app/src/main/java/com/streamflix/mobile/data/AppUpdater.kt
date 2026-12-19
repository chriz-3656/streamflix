package com.streamflix.mobile.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.streamflix.mobile.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import org.json.JSONArray
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.coroutines.coroutineContext

data class UpdateInfo(
    val versionName: String,
    val tagName: String,
    val apkName: String,
    val apkUrl: String,
    val apkSizeBytes: Long,
    val releaseNotes: String
)

object AppUpdater {

    private const val RELEASES_API = "https://api.github.com/repos/chriz-3656/streamflix/releases?per_page=15"
    private const val PREFS = "streamflix_updater_prefs"
    private const val KEY_AUTO_CHECK = "auto_check_updates"
    private const val KEY_LAST_VERSION_CODE = "last_seen_version_code"
    private const val KEY_PENDING_CHANGELOG = "pending_update_changelog"
    private const val KEY_PENDING_VERSION_NAME = "pending_update_version_name"
    private const val KEY_DOWNLOADED_FOR_VERSION = "downloaded_apk_version"
    private const val UPDATES_DIR = "updates"

    fun updatesDir(context: Context): File = File(context.cacheDir, UPDATES_DIR).apply { mkdirs() }

    fun isAutoCheckEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_AUTO_CHECK, true)

    fun setAutoCheckEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putBoolean(KEY_AUTO_CHECK, enabled).apply()
    }

    /**
     * Deletes any downloaded APK files left over from a completed or abandoned update.
     */
    fun cleanupOldApks(context: Context) {
        runCatching {
            val dir = File(context.cacheDir, UPDATES_DIR)
            if (!dir.exists()) return
            dir.listFiles()?.forEach { file ->
                if (file.name.endsWith(".apk", ignoreCase = true) || file.name.endsWith(".tmp")) {
                    file.delete()
                }
            }
        }
    }

    /**
     * Saves the changelog of the update being installed so it can be shown right after upgrade.
     */
    fun savePendingUpdateMeta(context: Context, info: UpdateInfo) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_PENDING_VERSION_NAME, info.versionName)
            .putString(KEY_PENDING_CHANGELOG, info.releaseNotes)
            .putString(KEY_DOWNLOADED_FOR_VERSION, info.versionName)
            .apply()
    }

    /**
     * Returns (versionName, changelogText) if the app was just updated (or opened for the first time
     * on this version) and marks the current versionCode as seen. Cleans up leftover APKs too.
     */
    fun consumePostUpdateChangelog(context: Context, fallbackChangelog: String): Pair<String, String>? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val lastCode = prefs.getInt(KEY_LAST_VERSION_CODE, 0)
        val currentCode = BuildConfig.VERSION_CODE

        if (currentCode <= lastCode) {
            return null
        }

        // Remove any downloaded update APK now that the new version is running!
        cleanupOldApks(context)

        val savedVersion = prefs.getString(KEY_PENDING_VERSION_NAME, null)
        val savedNotes = prefs.getString(KEY_PENDING_CHANGELOG, null)
        val notes = if (!savedNotes.isNullOrBlank() && savedVersion == BuildConfig.VERSION_NAME) {
            savedNotes
        } else {
            fallbackChangelog
        }

        prefs.edit()
            .putInt(KEY_LAST_VERSION_CODE, currentCode)
            .remove(KEY_PENDING_CHANGELOG)
            .remove(KEY_PENDING_VERSION_NAME)
            .remove(KEY_DOWNLOADED_FOR_VERSION)
            .apply()

        return BuildConfig.VERSION_NAME to notes
    }

    /**
     * Checks GitHub Releases for the newest APK whose semantic version > BuildConfig.VERSION_NAME.
     */
    suspend fun checkForUpdate(currentVersion: String = BuildConfig.VERSION_NAME): UpdateInfo? =
        withContext(Dispatchers.IO) {
            val conn = (URL(RELEASES_API).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 12_000
                setRequestProperty("Accept", "application/vnd.github+json")
                setRequestProperty("User-Agent", "StreamFlixMobile/$currentVersion")
            }
            try {
                if (conn.responseCode !in 200..299) return@withContext null
                val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                val releases = JSONArray(body)

                var best: UpdateInfo? = null
                for (i in 0 until releases.length()) {
                    val rel = releases.optJSONObject(i) ?: continue
                    if (rel.optBoolean("draft", false) || rel.optBoolean("prerelease", false)) continue
                    val tag = rel.optString("tag_name").trim()
                    val ver = tag.removePrefix("v").removePrefix("V").trim()
                    if (compareVersions(ver, currentVersion) <= 0) continue

                    val assets = rel.optJSONArray("assets") ?: continue
                    for (j in 0 until assets.length()) {
                        val asset = assets.optJSONObject(j) ?: continue
                        val name = asset.optString("name")
                        if (!name.endsWith(".apk", ignoreCase = true)) continue
                        val url = asset.optString("browser_download_url")
                        if (url.isBlank()) continue
                        val size = asset.optLong("size", 0L)
                        val notes = rel.optString("body").ifBlank { "Bug fixes and performance improvements." }
                        val candidate = UpdateInfo(ver, tag, name, url, size, notes)
                        if (best == null || compareVersions(candidate.versionName, best.versionName) > 0) {
                            best = candidate
                        }
                    }
                }
                best
            } finally {
                conn.disconnect()
            }
        }

    /**
     * Downloads the APK cleanly into cacheDir/updates/, removing older APKs first.
     */
    suspend fun downloadApk(
        context: Context,
        info: UpdateInfo,
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit
    ): File = withContext(Dispatchers.IO) {
        cleanupOldApks(context)
        val dir = updatesDir(context)
        val tmpFile = File(dir, "update.apk.tmp")
        val finalFile = File(dir, "StreamFlix-${info.versionName}.apk")

        var urlStr = info.apkUrl
        var conn: HttpURLConnection? = null
        try {
            // Manually follow GitHub Release redirects (up to 5 hops)
            for (hop in 0..5) {
                val c = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 15_000
                    readTimeout = 30_000
                    instanceFollowRedirects = false
                    setRequestProperty("User-Agent", "StreamFlixMobile/${BuildConfig.VERSION_NAME}")
                }
                val code = c.responseCode
                if (code in listOf(301, 302, 303, 307, 308)) {
                    val loc = c.getHeaderField("Location")
                    c.disconnect()
                    if (loc.isNullOrBlank()) throw IllegalStateException("Empty redirect URL")
                    urlStr = loc
                    continue
                }
                if (code !in 200..299) {
                    c.disconnect()
                    throw IllegalStateException("HTTP $code downloading APK")
                }
                conn = c
                break
            }
            val activeConn = conn ?: throw IllegalStateException("Too many redirects")
            val total = activeConn.contentLengthLong.takeIf { it > 0 } ?: info.apkSizeBytes

            activeConn.inputStream.use { input ->
                tmpFile.outputStream().use { output ->
                    val buffer = ByteArray(16 * 1024)
                    var downloaded = 0L
                    var lastEmit = 0L
                    while (true) {
                        if (!coroutineContext.isActive) {
                            throw IllegalStateException("Download canceled")
                        }
                        val read = input.read(buffer)
                        if (read == -1) break
                        output.write(buffer, 0, read)
                        downloaded += read
                        val now = System.currentTimeMillis()
                        if (now - lastEmit >= 120L || downloaded == total) {
                            lastEmit = now
                            withContext(Dispatchers.Main) { onProgress(downloaded, total) }
                        }
                    }
                    output.flush()
                }
            }

            if (finalFile.exists()) finalFile.delete()
            if (!tmpFile.renameTo(finalFile)) {
                tmpFile.copyTo(finalFile, overwrite = true)
                tmpFile.delete()
            }
            savePendingUpdateMeta(context, info)
            finalFile
        } catch (e: Exception) {
            tmpFile.delete()
            finalFile.delete()
            throw e
        } finally {
            conn?.disconnect()
        }
    }

    fun canInstallPackages(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()

    fun openInstallPermissionSettings(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}")
            ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            context.startActivity(intent)
        }
    }

    fun launchInstaller(context: Context, apkFile: File) {
        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    fun compareVersions(a: String, b: String): Int {
        val pa = a.split(".").map { it.filter(Char::isDigit).toIntOrNull() ?: 0 }
        val pb = b.split(".").map { it.filter(Char::isDigit).toIntOrNull() ?: 0 }
        val maxLen = maxOf(pa.size, pb.size)
        for (i in 0 until maxLen) {
            val va = pa.getOrElse(i) { 0 }
            val vb = pb.getOrElse(i) { 0 }
            if (va != vb) return va.compareTo(vb)
        }
        return 0
    }
}
