package com.streamflix.mobile

import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.inputmethod.EditorInfo
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import com.streamflix.mobile.data.Channel
import com.streamflix.mobile.data.M3uParser
import com.streamflix.mobile.data.PlaylistSource
import com.streamflix.mobile.data.StreamFlixRepository
import com.streamflix.mobile.databinding.ActivityMainBinding
import com.streamflix.mobile.ui.ChannelAdapter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private lateinit var adapter: ChannelAdapter

    private var currentTab = Tab.CHANNELS
    private var currentPlaylist = PlaylistSource.GLOBAL
    private var allChannels: List<Channel> = emptyList()
    private var displayedChannels: List<Channel> = emptyList()
    private var favoriteUrls: Set<String> = emptySet()
    private var searchQuery: String = ""
    private var selectedCategory: String = "all"
    private var loadJob: Job? = null
    private var filterJob: Job? = null

    private enum class Tab { CHANNELS, FAVORITES, RECENT, STREAM }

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

        applyInsets()
        currentPlaylist = StreamFlixRepository.getPreferredPlaylist(this)
        refreshFavoriteSet()
        setupRecyclerView()
        setupPlaylistChips()
        setupCategoryChips()
        setupSearch()
        setupStreamTab()
        setupBottomNav()

        binding.swipeRefresh.setColorSchemeResources(R.color.accent_teal)
        binding.swipeRefresh.setOnRefreshListener {
            if (currentTab == Tab.CHANNELS) {
                loadSelectedPlaylist(forceRefresh = true)
            } else {
                refreshLocalTab()
                binding.swipeRefresh.isRefreshing = false
            }
        }

        binding.emptyRetryButton.setOnClickListener {
            loadSelectedPlaylist(forceRefresh = true)
        }

        binding.clearRecentButton.setOnClickListener {
            StreamFlixRepository.clearRecent(this)
            refreshLocalTab()
        }

        loadSelectedPlaylist(forceRefresh = false)
    }

    override fun onResume() {
        super.onResume()
        refreshFavoriteSet()
        if (currentTab == Tab.FAVORITES || currentTab == Tab.RECENT) {
            refreshLocalTab()
        } else if (currentTab == Tab.CHANNELS) {
            adapter.notifyDataSetChanged()
        }
    }

    private fun applyInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(binding.rootContainer) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            binding.topHeader.setPadding(
                (16 * resources.displayMetrics.density).toInt() + bars.left,
                (12 * resources.displayMetrics.density).toInt() + bars.top,
                (16 * resources.displayMetrics.density).toInt() + bars.right,
                (8 * resources.displayMetrics.density).toInt()
            )
            binding.bottomNav.setPadding(0, 0, 0, bars.bottom)
            insets
        }
    }

    private fun refreshFavoriteSet() {
        favoriteUrls = StreamFlixRepository.getFavorites(this).mapTo(HashSet()) { it.url }
    }

    private fun setupRecyclerView() {
        adapter = ChannelAdapter(
            isFavoriteProvider = { favoriteUrls.contains(it.url) },
            onChannelClick = { channel -> openPlayer(channel) },
            onFavoriteClick = { channel ->
                val added = StreamFlixRepository.toggleFavorite(this, channel)
                favoriteUrls = if (added) favoriteUrls + channel.url else favoriteUrls - channel.url
                if (currentTab == Tab.FAVORITES) {
                    refreshLocalTab()
                }
            }
        )
        binding.channelsRecyclerView.layoutManager = LinearLayoutManager(this)
        binding.channelsRecyclerView.adapter = adapter
        binding.channelsRecyclerView.setHasFixedSize(true)
    }

    private fun setupPlaylistChips() {
        val checkedId = when (currentPlaylist) {
            PlaylistSource.GLOBAL -> R.id.chipPlaylistGlobal
            PlaylistSource.INDIA -> R.id.chipPlaylistIndia
            PlaylistSource.ITALY_LIVE -> R.id.chipPlaylistItaly
            PlaylistSource.ITALY_CURATED -> R.id.chipPlaylistItalyCurated
        }
        binding.playlistChipGroup.check(checkedId)

        binding.playlistChipGroup.setOnCheckedStateChangeListener { _, checkedIds ->
            val id = checkedIds.firstOrNull() ?: return@setOnCheckedStateChangeListener
            val next = when (id) {
                R.id.chipPlaylistIndia -> PlaylistSource.INDIA
                R.id.chipPlaylistItaly -> PlaylistSource.ITALY_LIVE
                R.id.chipPlaylistItalyCurated -> PlaylistSource.ITALY_CURATED
                else -> PlaylistSource.GLOBAL
            }
            if (next != currentPlaylist) {
                currentPlaylist = next
                StreamFlixRepository.setPreferredPlaylist(this, next)
                binding.searchEditText.setText("")
                searchQuery = ""
                binding.categoryChipGroup.check(R.id.catAll)
                selectedCategory = "all"
                loadSelectedPlaylist(forceRefresh = false)
            }
        }
    }

    private fun setupCategoryChips() {
        binding.categoryChipGroup.setOnCheckedStateChangeListener { _, checkedIds ->
            val id = checkedIds.firstOrNull() ?: R.id.catAll
            selectedCategory = when (id) {
                R.id.catNews -> "news"
                R.id.catSports -> "sports"
                R.id.catEntertainment -> "entertainment"
                R.id.catMovies -> "movies"
                R.id.catMusic -> "music"
                R.id.catKids -> "kids"
                else -> "all"
            }
            applyFiltersAsync()
        }
    }

    private fun setupSearch() {
        binding.searchEditText.doAfterTextChanged { text ->
            searchQuery = text?.toString().orEmpty().trim().lowercase()
            applyFiltersAsync(debounceMs = 120L)
        }
    }

    private fun setupStreamTab() {
        binding.customUrlEditText.doAfterTextChanged { text ->
            val raw = text?.toString().orEmpty().trim()
            binding.urlFormatBadge.text = if (raw.isEmpty()) "AUTO" else M3uParser.detectFormat(raw)
            binding.customUrlError.visibility = View.GONE
        }

        binding.customUrlEditText.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                playCustomUrl()
                true
            } else {
                false
            }
        }

        binding.pasteUrlButton.setOnClickListener {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val pasted = cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty().trim()
            if (pasted.isNotEmpty()) {
                binding.customUrlEditText.setText(pasted)
                binding.customUrlEditText.setSelection(pasted.length)
            }
        }

        binding.playCustomUrlButton.setOnClickListener { playCustomUrl() }
        binding.chipSampleHls.setOnClickListener { fillAndPlaySample(SAMPLE_HLS) }
        binding.chipSampleDash.setOnClickListener { fillAndPlaySample(SAMPLE_DASH) }
        binding.chipSampleMp4.setOnClickListener { fillAndPlaySample(SAMPLE_MP4) }
    }

    private fun fillAndPlaySample(url: String) {
        binding.customUrlEditText.setText(url)
        binding.customUrlEditText.setSelection(url.length)
        playCustomUrl()
    }

    private fun playCustomUrl() {
        val raw = binding.customUrlEditText.text?.toString().orEmpty().trim()
        val parsed = Uri.parse(raw)
        val scheme = parsed.scheme?.lowercase()
        if (raw.isEmpty() || (scheme != "http" && scheme != "https") || parsed.host.isNullOrBlank()) {
            binding.customUrlError.text = "Please enter a valid http:// or https:// stream URL."
            binding.customUrlError.visibility = View.VISIBLE
            return
        }
        binding.customUrlError.visibility = View.GONE
        val customChannel = Channel(
            id = M3uParser.stableId(raw),
            name = "Direct Stream",
            group = M3uParser.detectFormat(raw),
            logo = "",
            resolution = scheme.uppercase(),
            url = raw,
            userAgent = "",
            playlistKey = "custom"
        )
        openPlayer(customChannel, useCurrentList = false)
    }

    private fun setupBottomNav() {
        binding.bottomNav.setOnItemSelectedListener { item ->
            currentTab = when (item.itemId) {
                R.id.nav_favorites -> Tab.FAVORITES
                R.id.nav_recent -> Tab.RECENT
                R.id.nav_stream -> Tab.STREAM
                else -> Tab.CHANNELS
            }
            updateTabVisibility()
            true
        }
    }

    private fun updateTabVisibility() {
        when (currentTab) {
            Tab.CHANNELS -> {
                binding.browseContainer.visibility = View.VISIBLE
                binding.streamTabContainer.visibility = View.GONE
                binding.playlistScroll.visibility = View.VISIBLE
                binding.categoryScroll.visibility = View.VISIBLE
                binding.searchLayout.visibility = View.VISIBLE
                binding.clearRecentButton.visibility = View.GONE
                binding.channelCountPill.visibility = View.VISIBLE
                binding.headerTitle.setText(R.string.app_name)
                applyFiltersAsync()
            }

            Tab.FAVORITES -> {
                binding.browseContainer.visibility = View.VISIBLE
                binding.streamTabContainer.visibility = View.GONE
                binding.playlistScroll.visibility = View.GONE
                binding.categoryScroll.visibility = View.GONE
                binding.searchLayout.visibility = View.GONE
                binding.clearRecentButton.visibility = View.GONE
                binding.channelCountPill.visibility = View.VISIBLE
                binding.headerTitle.setText(R.string.tab_favorites)
                refreshLocalTab()
            }

            Tab.RECENT -> {
                binding.browseContainer.visibility = View.VISIBLE
                binding.streamTabContainer.visibility = View.GONE
                binding.playlistScroll.visibility = View.GONE
                binding.categoryScroll.visibility = View.GONE
                binding.searchLayout.visibility = View.GONE
                binding.clearRecentButton.visibility = View.VISIBLE
                binding.channelCountPill.visibility = View.VISIBLE
                binding.headerTitle.setText(R.string.tab_recent)
                refreshLocalTab()
            }

            Tab.STREAM -> {
                binding.browseContainer.visibility = View.GONE
                binding.streamTabContainer.visibility = View.VISIBLE
                binding.clearRecentButton.visibility = View.GONE
                binding.channelCountPill.visibility = View.GONE
                binding.headerTitle.setText(R.string.tab_stream)
            }
        }
    }

    private fun refreshLocalTab() {
        val list = when (currentTab) {
            Tab.FAVORITES -> StreamFlixRepository.getFavorites(this)
            Tab.RECENT -> StreamFlixRepository.getRecent(this)
            else -> return
        }
        displayedChannels = list
        binding.channelCountPill.text = "${list.size}"
        adapter.submitList(list)
        binding.emptyRetryButton.visibility = View.GONE
        if (list.isEmpty()) {
            binding.emptyState.visibility = View.VISIBLE
            binding.emptyText.setText(
                if (currentTab == Tab.FAVORITES) R.string.empty_favorites else R.string.empty_recent
            )
        } else {
            binding.emptyState.visibility = View.GONE
        }
    }

    private fun loadSelectedPlaylist(forceRefresh: Boolean) {
        loadJob?.cancel()
        val source = currentPlaylist
        binding.swipeRefresh.isRefreshing = true
        binding.emptyState.visibility = View.GONE
        binding.emptyRetryButton.visibility = View.GONE
        binding.channelCountPill.text = "…"

        loadJob = lifecycleScope.launch {
            runCatching {
                StreamFlixRepository.loadPlaylist(this@MainActivity, source, forceRefresh)
            }.onSuccess { channels ->
                allChannels = channels
                binding.swipeRefresh.isRefreshing = false
                if (currentTab == Tab.CHANNELS) {
                    applyFiltersAsync()
                }
            }.onFailure { err ->
                allChannels = emptyList()
                displayedChannels = emptyList()
                adapter.submitList(emptyList())
                binding.swipeRefresh.isRefreshing = false
                binding.channelCountPill.text = "0"
                binding.emptyState.visibility = View.VISIBLE
                binding.emptyRetryButton.visibility = View.VISIBLE
                binding.emptyText.text = "Failed to load ${source.label}: ${err.localizedMessage ?: "network error"}"
            }
        }
    }

    private fun applyFiltersAsync(debounceMs: Long = 0L) {
        if (currentTab != Tab.CHANNELS) return
        filterJob?.cancel()
        val query = searchQuery
        val category = selectedCategory
        val sourceList = allChannels

        filterJob = lifecycleScope.launch {
            if (debounceMs > 0) delay(debounceMs)
            val filtered = withContext(Dispatchers.Default) {
                if (query.isEmpty() && category == "all") {
                    sourceList
                } else {
                    sourceList.filter { ch ->
                        val g = ch.group.lowercase()
                        val n = ch.name.lowercase()
                        val catMatch = when (category) {
                            "all" -> true
                            "news" -> g.contains("news") || g.contains("tg") || n.contains("news")
                            "sports" -> g.contains("sport") || g.contains("calcio") || n.contains("sport")
                            "entertainment" -> g.contains("entertain") || g.contains("general") || g.contains("rai") || g.contains("mediaset") || g.contains("discovery") || g.contains("sky")
                            "movies" -> g.contains("movie") || g.contains("cine") || g.contains("film")
                            "music" -> g.contains("music") || g.contains("radio")
                            "kids" -> g.contains("kid") || g.contains("cartoon") || g.contains("family") || g.contains("animation")
                            else -> true
                        }
                        val queryMatch = query.isEmpty() || n.contains(query) || g.contains(query)
                        catMatch && queryMatch
                    }
                }
            }

            displayedChannels = filtered
            binding.channelCountPill.text = "${filtered.size}"
            adapter.submitList(filtered) {
                if (debounceMs == 0L) binding.channelsRecyclerView.scrollToPosition(0)
            }
            binding.emptyRetryButton.visibility = View.GONE
            if (filtered.isEmpty() && sourceList.isNotEmpty()) {
                binding.emptyState.visibility = View.VISIBLE
                binding.emptyText.setText(R.string.empty_search)
            } else {
                binding.emptyState.visibility = View.GONE
            }
        }
    }

    private fun openPlayer(channel: Channel, useCurrentList: Boolean = true) {
        val listForZap = if (useCurrentList) displayedChannels else emptyList()
        StreamFlixRepository.setActivePlaylist(listForZap)
        StreamFlixRepository.addRecent(this, channel)
        startActivity(PlayerActivity.createIntent(this, channel))
    }
}
