package com.streamflix.mobile

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

enum class PlaybackStatus {
    IDLE,
    BUFFERING,
    PLAYING,
    PAUSED,
    ENDED,
    ERROR
}

data class PlayerUiState(
    val streamUrl: String = "",
    val activeUrl: String? = null,
    val detectedFormat: String = "AUTO",
    val urlScheme: String = "",
    val status: PlaybackStatus = PlaybackStatus.IDLE,
    val isPlaying: Boolean = false,
    val isFullscreen: Boolean = false,
    val errorMessage: String? = null
)

class PlayerViewModel : ViewModel() {

    private val _uiState = MutableStateFlow(PlayerUiState())
    val uiState: StateFlow<PlayerUiState> = _uiState.asStateFlow()

    fun onUrlChanged(raw: String) {
        val trimmed = raw.trim()
        _uiState.update {
            it.copy(
                streamUrl = trimmed,
                detectedFormat = detectFormatLabel(trimmed),
                urlScheme = detectScheme(trimmed)
            )
        }
    }

    /**
     * Validates a user-supplied HTTP/HTTPS URL and returns it if playable.
     * Sets an inline error message when the input is empty or unsupported.
     */
    fun prepareStreamUrl(rawInput: String): String? {
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty()) {
            _uiState.update {
                it.copy(
                    status = PlaybackStatus.ERROR,
                    isPlaying = false,
                    errorMessage = "Please enter an HTTP or HTTPS stream URL."
                )
            }
            return null
        }

        val parsed = Uri.parse(trimmed)
        val scheme = parsed.scheme?.lowercase()
        if ((scheme != "http" && scheme != "https") || parsed.host.isNullOrBlank()) {
            _uiState.update {
                it.copy(
                    status = PlaybackStatus.ERROR,
                    isPlaying = false,
                    errorMessage = "Only valid http:// or https:// stream URLs are supported."
                )
            }
            return null
        }

        _uiState.update {
            it.copy(
                streamUrl = trimmed,
                activeUrl = trimmed,
                detectedFormat = detectFormatLabel(trimmed),
                urlScheme = scheme.uppercase(),
                status = PlaybackStatus.BUFFERING,
                errorMessage = null
            )
        }
        return trimmed
    }

    fun onPlaybackStateChanged(isPlaying: Boolean, status: PlaybackStatus) {
        _uiState.update { current ->
            val nextError = if (status == PlaybackStatus.PLAYING || status == PlaybackStatus.BUFFERING) {
                null
            } else {
                current.errorMessage
            }
            current.copy(
                isPlaying = isPlaying,
                status = status,
                errorMessage = nextError
            )
        }
    }

    fun onPlayerError(error: PlaybackException) {
        val detail = error.localizedMessage ?: error.cause?.localizedMessage ?: "Unable to play stream."
        val readable = "[${error.errorCodeName}] $detail"
        _uiState.update {
            it.copy(
                status = PlaybackStatus.ERROR,
                isPlaying = false,
                errorMessage = readable
            )
        }
    }

    fun onStopped() {
        _uiState.update {
            it.copy(
                activeUrl = null,
                isPlaying = false,
                status = PlaybackStatus.IDLE,
                errorMessage = null
            )
        }
    }

    fun setFullscreen(fullscreen: Boolean) {
        _uiState.update { it.copy(isFullscreen = fullscreen) }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    fun resolveMimeType(url: String): String? {
        val path = url.substringBefore('?').substringBefore('#').lowercase()
        return when {
            path.endsWith(".m3u8") || path.endsWith(".m3u") -> MimeTypes.APPLICATION_M3U8
            path.endsWith(".mpd") -> MimeTypes.APPLICATION_MPD
            path.endsWith(".mp4") || path.endsWith(".m4v") -> MimeTypes.VIDEO_MP4
            path.endsWith(".webm") -> MimeTypes.VIDEO_WEBM
            else -> null // Let Media3 auto-detect (supports extensionless relinker URLs).
        }
    }

    private fun detectFormatLabel(url: String): String {
        val path = url.substringBefore('?').substringBefore('#').lowercase()
        return when {
            path.isEmpty() -> "AUTO"
            path.endsWith(".m3u8") || path.endsWith(".m3u") -> "HLS"
            path.endsWith(".mpd") -> "DASH"
            path.endsWith(".mp4") || path.endsWith(".m4v") -> "MP4"
            path.endsWith(".webm") -> "WEBM"
            else -> "AUTO"
        }
    }

    private fun detectScheme(url: String): String {
        val lower = url.lowercase()
        return when {
            lower.startsWith("https://") -> "HTTPS"
            lower.startsWith("http://") -> "HTTP (Cleartext)"
            else -> ""
        }
    }
}
