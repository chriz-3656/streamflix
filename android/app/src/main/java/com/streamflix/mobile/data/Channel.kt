package com.streamflix.mobile.data

import org.json.JSONObject

enum class PlaylistSource(
    val key: String,
    val label: String,
    val url: String?,
    val assetFile: String?,
    val allowAnyHttp: Boolean
) {
    GLOBAL("global", "Global", "https://iptv-org.github.io/iptv/index.m3u", null, false),
    INDIA("india", "India", "https://iptv-org.github.io/iptv/countries/in.m3u", null, false),
    ITALY_LIVE("italy", "Italy", "https://iptv-org.github.io/iptv/countries/it.m3u", null, false),
    ITALY_CURATED("italy_curated", "IT Curated", null, "iptvitaly.m3u", true);

    companion object {
        fun fromKey(key: String?): PlaylistSource =
            entries.firstOrNull { it.key == key } ?: GLOBAL
    }
}

data class Channel(
    val id: String,
    val name: String,
    val group: String,
    val logo: String,
    val resolution: String,
    val url: String,
    val userAgent: String,
    val playlistKey: String
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("group", group)
        put("logo", logo)
        put("resolution", resolution)
        put("url", url)
        put("userAgent", userAgent)
        put("playlistKey", playlistKey)
    }

    companion object {
        fun fromJson(obj: JSONObject): Channel? {
            val url = obj.optString("url").trim()
            if (url.isEmpty()) return null
            return Channel(
                id = obj.optString("id").ifBlank { M3uParser.stableId(url) },
                name = obj.optString("name", "Channel"),
                group = obj.optString("group", "General"),
                logo = obj.optString("logo", ""),
                resolution = obj.optString("resolution", "LIVE"),
                url = url,
                userAgent = obj.optString("userAgent", ""),
                playlistKey = obj.optString("playlistKey", "global")
            )
        }
    }
}
