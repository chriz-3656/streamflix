package com.streamflix.mobile

import android.annotation.SuppressLint
import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.util.Rational
import android.view.MotionEvent
import android.view.View
import androidx.activity.OnBackPressedCallback
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.recyclerview.widget.LinearLayoutManager
import coil.load
import com.streamflix.mobile.data.Channel
import com.streamflix.mobile.data.M3uParser
import com.streamflix.mobile.data.StreamFlixRepository
import com.streamflix.mobile.databinding.ActivityPlayerBinding
import com.streamflix.mobile.ui.ChannelAdapter
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(UnstableApi::class)
class PlayerActivity : AppCompatActivity() {

    private lateinit var binding: ActivityPlayerBinding
    private lateinit var upNextAdapter: ChannelAdapter

    private var player: ExoPlayer? = null
    private var playlist: List<Channel> = emptyList()
    private var currentChannel: Channel? = null
    private var currentIndex: Int = -1
    private var isFullscreen: Boolean = false
    private var isMiniPlayer: Boolean = false
    private var autoSkipJob: Job? = null
    private var favoriteUrls: Set<String> = emptySet()

    // Drag offsets for movable mini-player window
    private var dragDX = 0f
    private var dragDY = 0f

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        binding = ActivityPlayerBinding.inflate(layoutInflater)
        setContentView(binding.root)

        applyInsets()
        playlist = StreamFlixRepository.lastActivePlaylist
        favoriteUrls = StreamFlixRepository.getFavorites(this).mapTo(HashSet()) { it.url }

        val initialChannel = extractChannelFromIntent(intent)
        if (initialChannel == null) {
            finish()
            return
        }

        setupUpNextList()
        bindControls()
        setupDraggableMiniPlayer()

        binding.autoSkipSwitch.isChecked = StreamFlixRepository.isAutoSkipEnabled(this)
        binding.autoSkipSwitch.setOnCheckedChangeListener { _, checked ->
            StreamFlixRepository.setAutoSkipEnabled(this, checked)
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    isFullscreen -> applyFullscreen(false)
                    isMiniPlayer -> setMiniPlayerMode(false)
                    else -> {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        })

        playChannel(initialChannel)
    }

    private fun extractChannelFromIntent(src: Intent): Channel? {
        val url = src.getStringExtra(EXTRA_URL)?.trim().orEmpty()
        if (url.isEmpty()) return null
        return Channel(
            id = src.getStringExtra(EXTRA_ID).orEmpty().ifBlank { M3uParser.stableId(url) },
            name = src.getStringExtra(EXTRA_NAME).orEmpty().ifBlank { "Stream" },
            group = src.getStringExtra(EXTRA_GROUP).orEmpty().ifBlank { "Live" },
            logo = src.getStringExtra(EXTRA_LOGO).orEmpty(),
            resolution = src.getStringExtra(EXTRA_RESOLUTION).orEmpty().ifBlank { "LIVE" },
            url = url,
            userAgent = src.getStringExtra(EXTRA_UA).orEmpty(),
            playlistKey = src.getStringExtra(EXTRA_PLAYLIST).orEmpty().ifBlank { "global" }
        )
    }

    private fun applyInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(binding.playerRoot) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            if (isFullscreen) {
                view.setPadding(0, 0, 0, 0)
            } else {
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            }
            insets
        }
    }

    private fun setupUpNextList() {
        upNextAdapter = ChannelAdapter(
            isFavoriteProvider = { favoriteUrls.contains(it.url) },
            onChannelClick = { ch -> playChannel(ch) },
            onFavoriteClick = { ch ->
                val added = StreamFlixRepository.toggleFavorite(this, ch)
                favoriteUrls = if (added) favoriteUrls + ch.url else favoriteUrls - ch.url
                if (currentChannel?.url == ch.url) updateFavoriteButton()
            }
        )
        binding.upNextRecyclerView.layoutManager = LinearLayoutManager(this)
        binding.upNextRecyclerView.adapter = upNextAdapter
    }

    private fun bindControls() {
        binding.backButton.setOnClickListener {
            when {
                isFullscreen -> applyFullscreen(false)
                isMiniPlayer -> setMiniPlayerMode(false)
                else -> finish()
            }
        }

        binding.playPauseButton.setOnClickListener {
            val exo = player ?: return@setOnClickListener
            if (exo.isPlaying) {
                exo.pause()
            } else {
                if (exo.playbackState == Player.STATE_ENDED) exo.seekTo(0)
                exo.play()
            }
        }

        binding.prevChannelButton.setOnClickListener { stepChannel(-1) }
        binding.nextChannelButton.setOnClickListener { stepChannel(1) }

        binding.playerFavButton.setOnClickListener {
            val ch = currentChannel ?: return@setOnClickListener
            val added = StreamFlixRepository.toggleFavorite(this, ch)
            favoriteUrls = if (added) favoriteUrls + ch.url else favoriteUrls - ch.url
            updateFavoriteButton()
            upNextAdapter.notifyDataSetChanged()
        }

        binding.miniPlayerButton.setOnClickListener {
            setMiniPlayerMode(!isMiniPlayer)
        }

        binding.miniExpandButton.setOnClickListener {
            setMiniPlayerMode(false)
        }

        binding.fullscreenButton.setOnClickListener {
            if (isMiniPlayer) setMiniPlayerMode(false)
            applyFullscreen(!isFullscreen)
        }

        binding.retryButton.setOnClickListener {
            currentChannel?.let { playChannel(it) }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            binding.pipButton.visibility = View.VISIBLE
            binding.pipButton.setOnClickListener { enterPip() }
        } else {
            binding.pipButton.visibility = View.GONE
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun setupDraggableMiniPlayer() {
        binding.videoStage.setOnTouchListener { view, event ->
            if (!isMiniPlayer) return@setOnTouchListener false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    dragDX = view.x - event.rawX
                    dragDY = view.y - event.rawY
                    true
                }

                MotionEvent.ACTION_MOVE -> {
                    val parent = binding.playerRoot
                    val margin = (8 * resources.displayMetrics.density)
                    val maxX = (parent.width - view.width - margin).coerceAtLeast(margin)
                    val maxY = (parent.height - view.height - margin).coerceAtLeast(margin)
                    view.x = (event.rawX + dragDX).coerceIn(margin, maxX)
                    view.y = (event.rawY + dragDY).coerceIn(margin, maxY)
                    true
                }

                else -> false
            }
        }
    }

    private fun setMiniPlayerMode(enable: Boolean) {
        if (isFullscreen && enable) applyFullscreen(false)
        isMiniPlayer = enable
        val density = resources.displayMetrics.density

        val stageParams = binding.videoStage.layoutParams as ConstraintLayout.LayoutParams
        val spacerParams = binding.stageSpacer.layoutParams as ConstraintLayout.LayoutParams

        if (enable) {
            // Collapse spacer so details/Up Next expand cleanly while floating window hovers on top
            spacerParams.dimensionRatio = null
            spacerParams.height = 0
            binding.stageSpacer.layoutParams = spacerParams

            stageParams.width = (208 * density).toInt()
            stageParams.height = (117 * density).toInt()
            stageParams.dimensionRatio = null
            stageParams.topToBottom = ConstraintLayout.LayoutParams.UNSET
            stageParams.startToStart = ConstraintLayout.LayoutParams.UNSET
            stageParams.bottomToBottom = ConstraintLayout.LayoutParams.PARENT_ID
            stageParams.endToEnd = ConstraintLayout.LayoutParams.PARENT_ID
            val m = (14 * density).toInt()
            stageParams.setMargins(m, m, m, m)
            binding.videoStage.layoutParams = stageParams
            binding.videoStage.radius = 12f * density
            binding.videoStage.strokeWidth = (1.5f * density).toInt()
            binding.playerView.useController = false
            binding.miniExpandButton.visibility = View.VISIBLE
            binding.miniHintText.visibility = View.VISIBLE
            binding.miniPlayerButton.setColorFilter(ContextCompat.getColor(this, R.color.accent_brand_hover))
        } else {
            binding.videoStage.translationX = 0f
            binding.videoStage.translationY = 0f

            spacerParams.dimensionRatio = "16:9"
            spacerParams.height = 0
            binding.stageSpacer.layoutParams = spacerParams

            stageParams.width = 0
            stageParams.height = 0
            stageParams.dimensionRatio = "16:9"
            stageParams.bottomToBottom = ConstraintLayout.LayoutParams.UNSET
            stageParams.topToBottom = R.id.playerTopBar
            stageParams.startToStart = ConstraintLayout.LayoutParams.PARENT_ID
            stageParams.endToEnd = ConstraintLayout.LayoutParams.PARENT_ID
            stageParams.setMargins(0, 0, 0, 0)
            binding.videoStage.layoutParams = stageParams
            binding.videoStage.radius = 0f
            binding.videoStage.strokeWidth = 0
            binding.playerView.useController = true
            binding.miniExpandButton.visibility = View.GONE
            binding.miniHintText.visibility = View.GONE
            binding.miniPlayerButton.setColorFilter(ContextCompat.getColor(this, R.color.text_secondary))
        }
    }

    private fun stepChannel(delta: Int) {
        if (playlist.size < 2) return
        val nextIdx = if (currentIndex < 0) 0 else (currentIndex + delta + playlist.size) % playlist.size
        playChannel(playlist[nextIdx])
    }

    private fun playChannel(channel: Channel) {
        autoSkipJob?.cancel()
        currentChannel = channel
        currentIndex = playlist.indexOfFirst { it.url == channel.url }
        StreamFlixRepository.addRecent(this, channel)

        binding.topChannelTitle.text = channel.name
        binding.nowPlayingName.text = channel.name
        val fmt = M3uParser.detectFormat(channel.url)
        binding.nowPlayingMeta.text = "${channel.group} • ${channel.resolution.uppercase()} • $fmt"
        binding.errorCard.visibility = View.GONE
        setStatus(R.string.status_buffering, R.color.status_buffering)

        if (channel.logo.isNotEmpty()) {
            binding.nowPlayingLogo.visibility = View.VISIBLE
            binding.nowPlayingLogo.load(channel.logo) {
                crossfade(true)
                listener(onError = { _, _ -> binding.nowPlayingLogo.visibility = View.INVISIBLE })
            }
        } else {
            binding.nowPlayingLogo.setImageDrawable(null)
            binding.nowPlayingLogo.visibility = View.INVISIBLE
        }

        updateFavoriteButton()
        updateNavButtons()
        updateUpNextSlice()

        releasePlayer()
        val ua = channel.userAgent.ifBlank { "Mozilla/5.0 (Linux; Android) StreamFlixMobile/2.7" }
        val httpFactory = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(12_000)
            .setReadTimeoutMs(15_000)
            .setUserAgent(ua)

        val mediaSourceFactory = DefaultMediaSourceFactory(this)
            .setDataSourceFactory(httpFactory)

        val exo = ExoPlayer.Builder(this)
            .setMediaSourceFactory(mediaSourceFactory)
            .build()

        exo.addListener(playerListener)
        binding.playerView.player = exo
        binding.playerView.setFullscreenButtonClickListener { full ->
            if (isMiniPlayer) setMiniPlayerMode(false)
            applyFullscreen(full)
        }

        val mimeType = resolveMimeType(channel.url)
        val itemBuilder = MediaItem.Builder().setUri(channel.url)
        if (mimeType != null) itemBuilder.setMimeType(mimeType)

        exo.setMediaItem(itemBuilder.build())
        exo.prepare()
        exo.playWhenReady = true
        player = exo
    }

    private fun updateFavoriteButton() {
        val fav = currentChannel?.let { favoriteUrls.contains(it.url) } ?: false
        binding.playerFavButton.setImageResource(
            if (fav) R.drawable.ic_heart_filled else R.drawable.ic_heart_outline
        )
        binding.playerFavButton.setColorFilter(
            ContextCompat.getColor(this, if (fav) R.color.accent_brand else R.color.text_secondary)
        )
    }

    private fun updateNavButtons() {
        val hasQueue = playlist.size > 1
        binding.prevChannelButton.isEnabled = hasQueue
        binding.nextChannelButton.isEnabled = hasQueue
        binding.prevChannelButton.alpha = if (hasQueue) 1f else 0.35f
        binding.nextChannelButton.alpha = if (hasQueue) 1f else 0.35f
    }

    private fun updateUpNextSlice() {
        if (playlist.size <= 1) {
            binding.upNextLabel.visibility = View.GONE
            binding.upNextRecyclerView.visibility = View.GONE
            return
        }
        binding.upNextLabel.visibility = View.VISIBLE
        binding.upNextRecyclerView.visibility = View.VISIBLE
        val start = if (currentIndex >= 0) currentIndex + 1 else 0
        val count = minOf(60, playlist.size - 1)
        val slice = ArrayList<Channel>(count)
        for (i in 0 until count) {
            slice.add(playlist[(start + i) % playlist.size])
        }
        upNextAdapter.submitList(slice)
    }

    private val playerListener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            val exo = player ?: return
            when (playbackState) {
                Player.STATE_BUFFERING -> setStatus(R.string.status_buffering, R.color.status_buffering)
                Player.STATE_READY -> {
                    binding.errorCard.visibility = View.GONE
                    if (exo.playWhenReady) {
                        setStatus(R.string.status_playing, R.color.status_live)
                    } else {
                        setStatus(R.string.status_paused, R.color.accent_sky)
                    }
                }
                Player.STATE_ENDED -> setStatus(R.string.status_ended, R.color.text_secondary)
                Player.STATE_IDLE -> Unit
            }
            syncPlayPauseButton(exo.isPlaying)
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            syncPlayPauseButton(isPlaying)
            if (isPlaying) {
                binding.errorCard.visibility = View.GONE
                setStatus(R.string.status_playing, R.color.status_live)
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            setStatus(R.string.status_error, R.color.status_error_text)
            val detail = error.localizedMessage ?: error.cause?.localizedMessage ?: "Stream unavailable."
            binding.errorMessageText.text = "[${error.errorCodeName}] $detail"
            binding.errorCard.visibility = View.VISIBLE
            syncPlayPauseButton(false)

            if (binding.autoSkipSwitch.isChecked && playlist.size > 1) {
                autoSkipJob?.cancel()
                autoSkipJob = lifecycleScope.launch {
                    delay(2500)
                    stepChannel(1)
                }
            }
        }
    }

    private fun setStatus(textRes: Int, colorRes: Int) {
        binding.statusPill.setText(textRes)
        binding.statusPill.setTextColor(ContextCompat.getColor(this, colorRes))
    }

    private fun syncPlayPauseButton(isPlaying: Boolean) {
        if (isPlaying) {
            binding.playPauseButton.setText(R.string.action_pause)
            binding.playPauseButton.setIconResource(R.drawable.ic_pause)
        } else {
            binding.playPauseButton.setText(R.string.action_play)
            binding.playPauseButton.setIconResource(R.drawable.ic_play)
        }
    }

    private fun applyFullscreen(fullscreen: Boolean) {
        isFullscreen = fullscreen
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        val params = binding.videoStage.layoutParams as ConstraintLayout.LayoutParams

        if (fullscreen) {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            binding.playerTopBar.visibility = View.GONE
            binding.playerDetailsContainer.visibility = View.GONE
            binding.stageSpacer.visibility = View.GONE
            binding.videoStage.translationX = 0f
            binding.videoStage.translationY = 0f
            params.width = 0
            params.height = 0
            params.dimensionRatio = null
            params.topToTop = ConstraintLayout.LayoutParams.PARENT_ID
            params.bottomToBottom = ConstraintLayout.LayoutParams.PARENT_ID
            params.startToStart = ConstraintLayout.LayoutParams.PARENT_ID
            params.endToEnd = ConstraintLayout.LayoutParams.PARENT_ID
            params.topToBottom = ConstraintLayout.LayoutParams.UNSET
            params.setMargins(0, 0, 0, 0)
            binding.playerRoot.setPadding(0, 0, 0, 0)
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            controller.show(WindowInsetsCompat.Type.systemBars())
            binding.playerTopBar.visibility = View.VISIBLE
            binding.playerDetailsContainer.visibility = View.VISIBLE
            binding.stageSpacer.visibility = View.VISIBLE
            params.width = 0
            params.height = 0
            params.dimensionRatio = "16:9"
            params.topToTop = ConstraintLayout.LayoutParams.UNSET
            params.bottomToBottom = ConstraintLayout.LayoutParams.UNSET
            params.startToStart = ConstraintLayout.LayoutParams.PARENT_ID
            params.endToEnd = ConstraintLayout.LayoutParams.PARENT_ID
            params.topToBottom = R.id.playerTopBar
            params.setMargins(0, 0, 0, 0)
            ViewCompat.requestApplyInsets(binding.playerRoot)
        }
        binding.videoStage.layoutParams = params
    }

    private fun enterPip() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (isMiniPlayer) setMiniPlayerMode(false)
            val params = PictureInPictureParams.Builder()
                .setAspectRatio(Rational(16, 9))
                .build()
            enterPictureInPictureMode(params)
        }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            StreamFlixRepository.isAutoPipEnabled(this) &&
            player?.isPlaying == true
        ) {
            enterPip()
        }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        binding.playerTopBar.visibility = if (isInPictureInPictureMode || isFullscreen) View.GONE else View.VISIBLE
        binding.playerDetailsContainer.visibility = if (isInPictureInPictureMode || isFullscreen) View.GONE else View.VISIBLE
        binding.stageSpacer.visibility = if (isInPictureInPictureMode || isFullscreen) View.GONE else View.VISIBLE
        binding.playerView.useController = !isInPictureInPictureMode && !isMiniPlayer
        binding.miniExpandButton.visibility = if (!isInPictureInPictureMode && isMiniPlayer) View.VISIBLE else View.GONE
    }

    private fun resolveMimeType(url: String): String? {
        val path = url.substringBefore('?').substringBefore('#').lowercase()
        return when {
            path.endsWith(".m3u8") || path.endsWith(".m3u") -> MimeTypes.APPLICATION_M3U8
            path.endsWith(".mpd") -> MimeTypes.APPLICATION_MPD
            path.endsWith(".mp4") || path.endsWith(".m4v") -> MimeTypes.VIDEO_MP4
            path.endsWith(".webm") -> MimeTypes.VIDEO_WEBM
            else -> null
        }
    }

    private fun releasePlayer() {
        binding.playerView.player = null
        player?.removeListener(playerListener)
        player?.release()
        player = null
    }

    override fun onStop() {
        super.onStop()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || !isInPictureInPictureMode) {
            player?.pause()
        }
    }

    override fun onDestroy() {
        autoSkipJob?.cancel()
        releasePlayer()
        super.onDestroy()
    }

    companion object {
        private const val EXTRA_ID = "extra_id"
        private const val EXTRA_NAME = "extra_name"
        private const val EXTRA_GROUP = "extra_group"
        private const val EXTRA_LOGO = "extra_logo"
        private const val EXTRA_RESOLUTION = "extra_resolution"
        private const val EXTRA_URL = "extra_url"
        private const val EXTRA_UA = "extra_ua"
        private const val EXTRA_PLAYLIST = "extra_playlist"

        fun createIntent(context: Context, channel: Channel): Intent =
            Intent(context, PlayerActivity::class.java).apply {
                putExtra(EXTRA_ID, channel.id)
                putExtra(EXTRA_NAME, channel.name)
                putExtra(EXTRA_GROUP, channel.group)
                putExtra(EXTRA_LOGO, channel.logo)
                putExtra(EXTRA_RESOLUTION, channel.resolution)
                putExtra(EXTRA_URL, channel.url)
                putExtra(EXTRA_UA, channel.userAgent)
                putExtra(EXTRA_PLAYLIST, channel.playlistKey)
            }
    }
}
