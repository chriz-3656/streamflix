package com.streamflix.mobile.data

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

object StreamFlixRepository {

    private const val PREFS_NAME = "streamflix_mobile_prefs"
    private const val KEY_FAVORITES = "favorites_v1"
    private const val KEY_RECENT = "recent_v1"
    private const val KEY_PLAYLIST = "preferred_playlist"
    private const val KEY_AUTO_SKIP = "auto_skip_on_error"
    private const val KEY_AUTO_PIP = "auto_pip_on_leave"
    private const val CACHE_TTL_MS = 30L * 60L * 1000L
    private const val MAX_RECENT = 30
    private const val MAX_FAVORITES = 200

    private val memoryCache = HashMap<String, Pair<Long, List<Channel>>>()
    @Volatile
    var lastActivePlaylist: List<Channel> = emptyList()
        private set

    fun setActivePlaylist(channels: List<Channel>) {
        lastActivePlaylist = channels
    }

    suspend fun loadPlaylist(
        context: Context,
        source: PlaylistSource,
        forceRefresh: Boolean = false
    ): List<Channel> = withContext(Dispatchers.IO) {
        val now = System.currentTimeMillis()
        if (!forceRefresh) {
            memoryCache[source.key]?.let { (savedAt, list) ->
                if (now - savedAt <= CACHE_TTL_MS && list.isNotEmpty()) {
                    return@withContext list
                }
            }
        }

        val rawText = when {
            source.assetFile != null -> {
                context.assets.open(source.assetFile).bufferedReader(Charsets.UTF_8).use { it.readText() }
            }

            source.url != null -> {
                val cacheFile = File(context.cacheDir, "playlist_${source.key}.m3u")
                val cacheFresh = !forceRefresh && cacheFile.exists() && (now - cacheFile.lastModified() <= CACHE_TTL_MS)
                if (cacheFresh) {
                    cacheFile.readText(Charsets.UTF_8)
                } else {
                    val downloaded = downloadText(source.url)
                    runCatching { cacheFile.writeText(downloaded, Charsets.UTF_8) }
                    downloaded
                }
            }

            else -> ""
        }

        val parsed = M3uParser.parse(rawText, source)
        if (parsed.isNotEmpty()) {
            memoryCache[source.key] = now to parsed
        }
        parsed
    }

    private fun downloadText(urlStr: String): String {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            readTimeout = 20_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) StreamFlixMobile/2.7")
        }
        return try {
            val code = conn.responseCode
            if (code !in 200..299) {
                throw IllegalStateException("HTTP $code loading playlist")
            }
            conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    // Settings
    fun getPreferredPlaylist(context: Context): PlaylistSource {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return PlaylistSource.fromKey(prefs.getString(KEY_PLAYLIST, PlaylistSource.GLOBAL.key))
    }

    fun setPreferredPlaylist(context: Context, source: PlaylistSource) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_PLAYLIST, source.key)
            .apply()
    }

    fun isAutoSkipEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_AUTO_SKIP, false)

    fun setAutoSkipEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_AUTO_SKIP, enabled)
            .apply()
    }

    fun isAutoPipEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_AUTO_PIP, true)

    fun setAutoPipEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_AUTO_PIP, enabled)
            .apply()
    }

    // Cache Management
    fun getPlaylistCacheBytes(context: Context): Long {
        val files = context.cacheDir.listFiles { f -> f.name.startsWith("playlist_") && f.name.endsWith(".m3u") }
            ?: return 0L
        return files.sumOf { it.length() }
    }

    fun getImageCacheBytes(context: Context): Long {
        val imgDir = File(context.cacheDir, "image_cache")
        return folderSize(imgDir)
    }

    fun getTotalCacheBytes(context: Context): Long = folderSize(context.cacheDir)

    fun clearPlaylistCache(context: Context) {
        memoryCache.clear()
        context.cacheDir.listFiles { f -> f.name.startsWith("playlist_") && f.name.endsWith(".m3u") }
            ?.forEach { it.delete() }
    }

    fun clearAllCache(context: Context) {
        memoryCache.clear()
        context.cacheDir.listFiles()?.forEach { it.deleteRecursively() }
    }

    private fun folderSize(dir: File): Long {
        if (!dir.exists()) return 0L
        return if (dir.isFile) {
            dir.length()
        } else {
            dir.listFiles()?.sumOf { folderSize(it) } ?: 0L
        }
    }

    fun formatBytes(bytes: Long): String = when {
        bytes < 1024L -> "$bytes B"
        bytes < 1024L * 1024L -> String.format("%.1f KB", bytes / 1024.0)
        else -> String.format("%.2f MB", bytes / (1024.0 * 1024.0))
    }

    // Favorites & Recent
    fun getFavorites(context: Context): List<Channel> = readChannelList(context, KEY_FAVORITES)

    fun isFavorite(context: Context, url: String): Boolean =
        getFavorites(context).any { it.url == url }

    fun toggleFavorite(context: Context, channel: Channel): Boolean {
        val list = getFavorites(context).toMutableList()
        val idx = list.indexOfFirst { it.url == channel.url }
        val added = if (idx >= 0) {
            list.removeAt(idx)
            false
        } else {
            list.add(0, channel)
            if (list.size > MAX_FAVORITES) list.subList(MAX_FAVORITES, list.size).clear()
            true
        }
        writeChannelList(context, KEY_FAVORITES, list)
        return added
    }

    fun getRecent(context: Context): List<Channel> = readChannelList(context, KEY_RECENT)

    fun addRecent(context: Context, channel: Channel) {
        val list = getRecent(context).filterNot { it.url == channel.url }.toMutableList()
        list.add(0, channel)
        if (list.size > MAX_RECENT) list.subList(MAX_RECENT, list.size).clear()
        writeChannelList(context, KEY_RECENT, list)
    }

    fun clearRecent(context: Context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_RECENT)
            .apply()
    }

    private fun readChannelList(context: Context, key: String): List<Channel> {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString(key, null)
            ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            buildList(arr.length()) {
                for (i in 0 until arr.length()) {
                    Channel.fromJson(arr.getJSONObject(i))?.let(::add)
                }
            }
        }.getOrDefault(emptyList())
    }

    private fun writeChannelList(context: Context, key: String, list: List<Channel>) {
        val arr = JSONArray()
        list.forEach { arr.put(it.toJson()) }
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(key, arr.toString())
            .apply()
    }
}
