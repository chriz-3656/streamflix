package com.streamflix.mobile.data

object M3uParser {

    private val RESOLUTION_REGEX = Regex("\\((\\d+p)\\)$", RegexOption.IGNORE_CASE)
    private val UA_REGEX = Regex("http-user-agent=(.+)$", RegexOption.IGNORE_CASE)

    fun parse(text: String, source: PlaylistSource): List<Channel> {
        val channels = ArrayList<Channel>(256)
        val seenUrls = HashSet<String>(256)

        var pendingName = ""
        var pendingGroup = "General"
        var pendingLogo = ""
        var pendingResolution = "LIVE"
        var pendingUa = ""
        var hasEntry = false

        for (rawLine in text.lineSequence()) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue

            when {
                line.startsWith("#EXTINF:") -> {
                    val commaIdx = findExtinfComma(line)
                    val attrs = if (commaIdx >= 0) line.substring(0, commaIdx) else line
                    val rawName = if (commaIdx >= 0) line.substring(commaIdx + 1).trim() else "Unknown Channel"
                    val resMatch = RESOLUTION_REGEX.find(rawName)
                    pendingResolution = resMatch?.groupValues?.get(1)?.lowercase() ?: "LIVE"
                    pendingName = rawName.replace(RESOLUTION_REGEX, "").trim().ifEmpty { rawName }
                    pendingGroup = extractAttr(attrs, "group-title").ifEmpty { "General" }
                    pendingLogo = sanitizeUrl(extractAttr(attrs, "tvg-logo"))
                    pendingUa = ""
                    hasEntry = true
                }

                line.startsWith("#EXTVLCOPT:") && hasEntry -> {
                    UA_REGEX.find(line)?.let { pendingUa = it.groupValues[1].trim() }
                }

                !line.startsWith("#") && hasEntry -> {
                    val url = sanitizeUrl(line)
                    if (url.isNotEmpty() && seenUrls.add(url) && isValidStreamUrl(url, source.allowAnyHttp)) {
                        channels.add(
                            Channel(
                                id = stableId(url),
                                name = pendingName,
                                group = pendingGroup,
                                logo = pendingLogo,
                                resolution = pendingResolution,
                                url = url,
                                userAgent = pendingUa,
                                playlistKey = source.key
                            )
                        )
                    }
                    hasEntry = false
                }
            }
        }

        return channels
    }

    fun stableId(url: String): String {
        var h = 2166136261L.toInt()
        for (ch in url) {
            h = h xor ch.code
            h *= 16777619
        }
        return "ch_" + h.toUInt().toString(36)
    }

    fun detectFormat(url: String): String {
        val path = url.substringBefore('?').substringBefore('#').lowercase()
        return when {
            path.endsWith(".m3u8") || path.endsWith(".m3u") -> "HLS"
            path.endsWith(".mpd") -> "DASH"
            path.endsWith(".mp4") || path.endsWith(".m4v") -> "MP4"
            path.endsWith(".webm") -> "WEBM"
            path.contains("relinker") -> "HLS"
            else -> "AUTO"
        }
    }

    private fun findExtinfComma(line: String): Int {
        var inQuotes = false
        for (i in line.indices) {
            val ch = line[i]
            if (ch == '"' && (i == 0 || line[i - 1] != '\\')) {
                inQuotes = !inQuotes
            } else if (ch == ',' && !inQuotes) {
                return i
            }
        }
        return line.lastIndexOf(',')
    }

    private fun extractAttr(attrs: String, name: String): String {
        val regex = Regex("""$name="([^"]*)"""", RegexOption.IGNORE_CASE)
        return regex.find(attrs)?.groupValues?.get(1)?.trim().orEmpty()
    }

    private fun sanitizeUrl(raw: String): String {
        val trimmed = raw.trim()
        val lower = trimmed.lowercase()
        return if (lower.startsWith("http://") || lower.startsWith("https://")) trimmed else ""
    }

    private fun isValidStreamUrl(url: String, allowAnyHttp: Boolean): Boolean {
        if (allowAnyHttp) return true
        val lower = url.lowercase()
        return lower.contains(".m3u8") ||
            lower.contains(".mpd") ||
            lower.contains(".mp4") ||
            lower.contains(".ts") ||
            lower.contains(".webm") ||
            lower.contains("live") ||
            lower.contains("stream") ||
            lower.contains("relinker") ||
            lower.contains("jmp2.uk/")
    }
}
