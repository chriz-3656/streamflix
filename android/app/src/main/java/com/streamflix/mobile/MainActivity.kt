package com.streamflix.mobile

import android.content.ClipboardManager
import android.content.Context
import android.content.pm.ActivityInfo
import android.os.Bundle
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import androidx.activity.OnBackPressedCallback
import androidx.activity.viewModels
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import com.streamflix.mobile.databinding.ActivityMainBinding
import kotlinx.coroutines.launch

@OptIn(UnstableApi::class)
class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private val viewModel: PlayerViewModel by viewModels()
    private var player: ExoPlayer? = null

    private companion object {
        const val SAMPLE_HLS = "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8"
        const val SAMPLE_DASH = "https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd"
        const val SAMPLE_MP4 = "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        applyEdgeToEdgeInsets()
        initializePlayer()
        bindUiControls()
        observeState()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (viewModel.uiState.value.isFullscreen) {
                    applyFullscreen(false)
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
    }

    private fun applyEdgeToEdgeInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(binding.rootContainer) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            if (viewModel.uiState.value.isFullscreen) {
                view.setPadding(0, 0, 0, 0)
            } else {
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            }
            insets
        }
    }

    private fun initializePlayer() {
        // Native HTTP client: no Origin/Referer headers, cross-protocol HTTP<->HTTPS redirects enabled.
        // CORS is a browser-only policy and does not apply to Media3/ExoPlayer.
        val httpFactory = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(12_000)
            .setReadTimeoutMs(15_000)
            .setUserAgent("Mozilla/5.0 (Linux; Android) StreamFlixMobile/1.0")

        val mediaSourceFactory = DefaultMediaSourceFactory(this)
            .setDataSourceFactory(httpFactory)

        player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(mediaSourceFactory)
            .build()
            .also { exoPlayer ->
                exoPlayer.addListener(playerListener)
                binding.playerView.player = exoPlayer
                binding.playerView.setFullscreenButtonClickListener { isFull ->
                    applyFullscreen(isFull)
                }
            }
    }

    private val playerListener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            val exo = player ?: return
            val status = when (playbackState) {
                Player.STATE_IDLE -> if (viewModel.uiState.value.errorMessage != null) PlaybackStatus.ERROR else PlaybackStatus.IDLE
                Player.STATE_BUFFERING -> PlaybackStatus.BUFFERING
                Player.STATE_READY -> if (exo.playWhenReady) PlaybackStatus.PLAYING else PlaybackStatus.PAUSED
                Player.STATE_ENDED -> PlaybackStatus.ENDED
                else -> PlaybackStatus.IDLE
            }
            viewModel.onPlaybackStateChanged(exo.isPlaying, status)
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            val exo = player ?: return
            val status = when {
                isPlaying -> PlaybackStatus.PLAYING
                exo.playbackState == Player.STATE_BUFFERING -> PlaybackStatus.BUFFERING
                exo.playbackState == Player.STATE_ENDED -> PlaybackStatus.ENDED
                exo.playbackState == Player.STATE_IDLE && viewModel.uiState.value.errorMessage != null -> PlaybackStatus.ERROR
                exo.playbackState == Player.STATE_IDLE -> PlaybackStatus.IDLE
                else -> PlaybackStatus.PAUSED
            }
            viewModel.onPlaybackStateChanged(isPlaying, status)
        }

        override fun onPlayerError(error: PlaybackException) {
            viewModel.onPlayerError(error)
        }
    }

    private fun bindUiControls() {
        binding.urlEditText.doAfterTextChanged { text ->
            viewModel.onUrlChanged(text?.toString().orEmpty())
        }

        binding.urlEditText.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                startStreamFromInput()
                true
            } else {
                false
            }
        }

        binding.pasteButton.setOnClickListener {
            val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val pasted = clipboard.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty().trim()
            if (pasted.isNotEmpty()) {
                binding.urlEditText.setText(pasted)
                binding.urlEditText.setSelection(pasted.length)
            }
        }

        binding.playPauseButton.setOnClickListener {
            val exo = player ?: return@setOnClickListener
            val currentInput = binding.urlEditText.text?.toString().orEmpty().trim()
            val activeUrl = viewModel.uiState.value.activeUrl

            if (activeUrl != null && currentInput == activeUrl && exo.playbackState != Player.STATE_IDLE) {
                if (exo.isPlaying) {
                    exo.pause()
                } else {
                    if (exo.playbackState == Player.STATE_ENDED) {
                        exo.seekTo(0)
                    }
                    exo.play()
                }
            } else {
                startStreamFromInput()
            }
        }

        binding.stopButton.setOnClickListener {
            player?.stop()
            player?.clearMediaItems()
            viewModel.onStopped()
        }

        binding.fullscreenButton.setOnClickListener {
            applyFullscreen(!viewModel.uiState.value.isFullscreen)
        }

        binding.retryButton.setOnClickListener {
            startStreamFromInput()
        }

        binding.chipSampleHls.setOnClickListener { loadSample(SAMPLE_HLS) }
        binding.chipSampleDash.setOnClickListener { loadSample(SAMPLE_DASH) }
        binding.chipSampleMp4.setOnClickListener { loadSample(SAMPLE_MP4) }
    }

    private fun loadSample(url: String) {
        binding.urlEditText.setText(url)
        binding.urlEditText.setSelection(url.length)
        startStreamFromInput()
    }

    private fun startStreamFromInput() {
        hideKeyboard()
        val raw = binding.urlEditText.text?.toString().orEmpty()
        val validUrl = viewModel.prepareStreamUrl(raw) ?: return
        val exo = player ?: return

        val mimeType = viewModel.resolveMimeType(validUrl)
        val itemBuilder = MediaItem.Builder().setUri(validUrl)
        if (mimeType != null) {
            itemBuilder.setMimeType(mimeType)
        }

        exo.setMediaItem(itemBuilder.build())
        exo.prepare()
        exo.playWhenReady = true
    }

    private fun applyFullscreen(fullscreen: Boolean) {
        viewModel.setFullscreen(fullscreen)
        val controller = WindowInsetsControllerCompat(window, window.decorView)

        val params = binding.playerCard.layoutParams as ConstraintLayout.LayoutParams
        if (fullscreen) {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE

            binding.topBar.visibility = View.GONE
            binding.controlsScroll.visibility = View.GONE
            binding.playerCard.radius = 0f
            binding.playerCard.strokeWidth = 0
            params.dimensionRatio = null
            params.setMargins(0, 0, 0, 0)
            params.bottomToBottom = ConstraintLayout.LayoutParams.PARENT_ID
            params.topToTop = ConstraintLayout.LayoutParams.PARENT_ID
            params.topToBottom = ConstraintLayout.LayoutParams.UNSET
            binding.rootContainer.setPadding(0, 0, 0, 0)
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            controller.show(WindowInsetsCompat.Type.systemBars())

            binding.topBar.visibility = View.VISIBLE
            binding.controlsScroll.visibility = View.VISIBLE
            val density = resources.displayMetrics.density
            binding.playerCard.radius = 16f * density
            binding.playerCard.strokeWidth = (1f * density).toInt()
            val marginH = (16f * density).toInt()
            val marginTop = (4f * density).toInt()
            params.dimensionRatio = "16:9"
            params.setMargins(marginH, marginTop, marginH, 0)
            params.bottomToBottom = ConstraintLayout.LayoutParams.UNSET
            params.topToTop = ConstraintLayout.LayoutParams.UNSET
            params.topToBottom = R.id.topBar
            ViewCompat.requestApplyInsets(binding.rootContainer)
        }
        binding.playerCard.layoutParams = params
    }

    private fun observeState() {
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.uiState.collect { state ->
                    binding.detectedFormatBadge.text = state.detectedFormat
                    binding.schemeBadge.text = state.urlScheme

                    val (labelRes, colorRes) = when (state.status) {
                        PlaybackStatus.IDLE -> R.string.status_idle to R.color.text_secondary
                        PlaybackStatus.BUFFERING -> R.string.status_buffering to R.color.status_buffering
                        PlaybackStatus.PLAYING -> R.string.status_playing to R.color.status_live
                        PlaybackStatus.PAUSED -> R.string.status_paused to R.color.accent_sky
                        PlaybackStatus.ENDED -> R.string.status_ended to R.color.text_secondary
                        PlaybackStatus.ERROR -> R.string.status_error to R.color.status_error_text
                    }
                    binding.statusPill.setText(labelRes)
                    binding.statusPill.setTextColor(ContextCompat.getColor(this@MainActivity, colorRes))

                    if (state.isPlaying) {
                        binding.playPauseButton.setText(R.string.action_pause)
                        binding.playPauseButton.setIconResource(R.drawable.ic_pause)
                    } else {
                        binding.playPauseButton.setText(R.string.action_play)
                        binding.playPauseButton.setIconResource(R.drawable.ic_play)
                    }

                    if (!state.errorMessage.isNullOrBlank()) {
                        binding.errorCard.visibility = View.VISIBLE
                        binding.errorMessageText.text = state.errorMessage
                    } else {
                        binding.errorCard.visibility = View.GONE
                    }
                }
            }
        }
    }

    private fun hideKeyboard() {
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        imm.hideSoftInputFromWindow(binding.urlEditText.windowToken, 0)
    }

    override fun onStop() {
        super.onStop()
        player?.pause()
    }

    override fun onDestroy() {
        binding.playerView.player = null
        player?.removeListener(playerListener)
        player?.release()
        player = null
        super.onDestroy()
    }
}
