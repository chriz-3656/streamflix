package com.streamflix.mobile.data

import org.json.JSONObject

enum class PlaylistSource(
    val key: String,
    val label: String,
    val url: String?,
    val assetFile: String?,
    val allowAnyHttp: Boolean,
    val isLanguage: Boolean = false
) {
    // Regions / Country playlists (all verified HTTP 200)
    GLOBAL("global", "Global", "https://iptv-org.github.io/iptv/index.m3u", null, false),
    INDIA("india", "India", "https://iptv-org.github.io/iptv/countries/in.m3u", null, false),
    ITALY_LIVE("italy", "Italy (Live)", "https://iptv-org.github.io/iptv/countries/it.m3u", null, false),
    ITALY_CURATED("italy_curated", "Italy (Curated)", null, "iptvitaly.m3u", true),
    USA("us", "USA", "https://iptv-org.github.io/iptv/countries/us.m3u", null, false),
    UK("uk", "UK", "https://iptv-org.github.io/iptv/countries/uk.m3u", null, false),
    UAE("ae", "UAE", "https://iptv-org.github.io/iptv/countries/ae.m3u", null, false),
    SPAIN("es", "Spain", "https://iptv-org.github.io/iptv/countries/es.m3u", null, false),
    FRANCE("fr", "France", "https://iptv-org.github.io/iptv/countries/fr.m3u", null, false),
    GERMANY("de", "Germany", "https://iptv-org.github.io/iptv/countries/de.m3u", null, false),
    BRAZIL("br", "Brazil", "https://iptv-org.github.io/iptv/countries/br.m3u", null, false),
    CANADA("ca", "Canada", "https://iptv-org.github.io/iptv/countries/ca.m3u", null, false),
    JAPAN("jp", "Japan", "https://iptv-org.github.io/iptv/countries/jp.m3u", null, false),
    KOREA("kr", "South Korea", "https://iptv-org.github.io/iptv/countries/kr.m3u", null, false),

    // Languages (all verified HTTP 200)
    LANG_ENG("lang_eng", "English", "https://iptv-org.github.io/iptv/languages/eng.m3u", null, false, true),
    LANG_HIN("lang_hin", "Hindi", "https://iptv-org.github.io/iptv/languages/hin.m3u", null, false, true),
    LANG_MAL("lang_mal", "Malayalam", "https://iptv-org.github.io/iptv/languages/mal.m3u", null, false, true),
    LANG_TAM("lang_tam", "Tamil", "https://iptv-org.github.io/iptv/languages/tam.m3u", null, false, true),
    LANG_TEL("lang_tel", "Telugu", "https://iptv-org.github.io/iptv/languages/tel.m3u", null, false, true),
    LANG_ITA("lang_ita", "Italian", "https://iptv-org.github.io/iptv/languages/ita.m3u", null, false, true),
    LANG_SPA("lang_spa", "Spanish", "https://iptv-org.github.io/iptv/languages/spa.m3u", null, false, true),
    LANG_FRA("lang_fra", "French", "https://iptv-org.github.io/iptv/languages/fra.m3u", null, false, true),
    LANG_DEU("lang_deu", "German", "https://iptv-org.github.io/iptv/languages/deu.m3u", null, false, true),
    LANG_ARA("lang_ara", "Arabic", "https://iptv-org.github.io/iptv/languages/ara.m3u", null, false, true),
    LANG_POR("lang_por", "Portuguese", "https://iptv-org.github.io/iptv/languages/por.m3u", null, false, true);

    companion object {
        val regions: List<PlaylistSource> get() = entries.filter { !it.isLanguage }
        val languages: List<PlaylistSource> get() = entries.filter { it.isLanguage }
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
