package com.streamflix.mobile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import coil.imageLoader
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.streamflix.mobile.data.AppUpdater
import com.streamflix.mobile.data.Channel
import com.streamflix.mobile.data.M3uParser
import com.streamflix.mobile.data.PlaylistSource
import com.streamflix.mobile.data.StreamFlixRepository
import com.streamflix.mobile.data.UpdateInfo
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
    private var currentSource = PlaylistSource.GLOBAL
    private var activeLanguage: PlaylistSource? = null
    private var allChannels: List<Channel> = emptyList()
    private var displayedChannels: List<Channel> = emptyList()
    private var favoriteUrls: Set<String> = emptySet()
    private var searchQuery: String = ""
    private var selectedCategory: String = "all"
    private var loadJob: Job? = null
    private var filterJob: Job? = null
    private var downloadJob: Job? = null
    private var pendingInstallApk: java.io.File? = null
    private var updateCheckDoneThisSession = false

    private enum class Tab { CHANNELS, FAVORITES, RECENT, STREAM, SETTINGS }

    private companion object {
        const val SAMPLE_HLS = "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8"
        const val SAMPLE_DASH = "https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd"
        const val SAMPLE_MP4 = "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4"
        const val FALLBACK_CHANGELOG =
            "• Automatic update detection on startup\n" +
            "• In-app Update Checker in Settings with progress download\n" +
            "• Safe in-place upgrades with no package conflicts\n" +
            "• Automatic cleanup of downloaded APK after updating\n" +
            "• Post-update What's New changelog popup\n" +
            "• 14 Regions, 11 Languages, Cache Manager & draggable PiP"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        applyInsets()
        val saved = StreamFlixRepository.getPreferredPlaylist(this)
        if (saved.isLanguage) {
            activeLanguage = saved
        } else {
            currentSource = saved
        }
        updateFilterButtons()
        refreshFavoriteSet()
        setupRecyclerView()
        setupRegionAndLanguagePickers()
        setupCategoryChips()
        setupSearch()
        setupStreamTab()
        setupSettingsTab()
        setupBottomNav()

        binding.swipeRefresh.setColorSchemeResources(R.color.accent_brand)
        binding.swipeRefresh.setOnRefreshListener {
            if (currentTab == Tab.CHANNELS) {
                loadActiveSource(forceRefresh = true)
            } else {
                refreshLocalTab()
                binding.swipeRefresh.isRefreshing = false
            }
        }

        binding.emptyRetryButton.setOnClickListener {
            loadActiveSource(forceRefresh = true)
        }

        binding.clearRecentButton.setOnClickListener {
            StreamFlixRepository.clearRecent(this)
            refreshLocalTab()
        }

        loadActiveSource(forceRefresh = false)
        showPostUpdateChangelogIfNeeded()
        if (!updateCheckDoneThisSession && AppUpdater.isAutoCheckEnabled(this)) {
            updateCheckDoneThisSession = true
            checkForUpdates(manual = false)
        }
    }

    override fun onResume() {
        super.onResume()
        refreshFavoriteSet()
        // If user just returned from granting "Install unknown apps", resume installing immediately
        pendingInstallApk?.let { apk ->
            if (apk.exists() && AppUpdater.canInstallPackages(this)) {
                pendingInstallApk = null
                AppUpdater.launchInstaller(this, apk)
                return
            }
        }
        if (currentTab == Tab.FAVORITES || currentTab == Tab.RECENT) {
            refreshLocalTab()
        } else if (currentTab == Tab.SETTINGS) {
            updateCacheSummary()
            binding.settingAutoSkip.isChecked = StreamFlixRepository.isAutoSkipEnabled(this)
            binding.settingAutoPip.isChecked = StreamFlixRepository.isAutoPipEnabled(this)
            binding.settingAutoCheckUpdates.isChecked = AppUpdater.isAutoCheckEnabled(this)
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
                if (currentTab == Tab.FAVORITES) refreshLocalTab()
            }
        )
        binding.channelsRecyclerView.layoutManager = LinearLayoutManager(this)
        binding.channelsRecyclerView.adapter = adapter
        binding.channelsRecyclerView.setHasFixedSize(true)
    }

    private fun updateFilterButtons() {
        binding.regionPickerButton.text = if (activeLanguage == null) currentSource.label else "Region"
        binding.languagePickerButton.text = activeLanguage?.label ?: "Language"
    }

    private fun setupRegionAndLanguagePickers() {
        binding.regionPickerButton.setOnClickListener {
            val regions = PlaylistSource.regions
            val labels = regions.map { it.label }.toTypedArray()
            val selected = if (activeLanguage == null) regions.indexOf(currentSource).coerceAtLeast(0) else -1
            MaterialAlertDialogBuilder(this)
                .setTitle("Select Region / Country")
                .setSingleChoiceItems(labels, selected) { dialog, which ->
                    activeLanguage = null
                    currentSource = regions[which]
                    StreamFlixRepository.setPreferredPlaylist(this, currentSource)
                    resetFiltersAndReload()
                    dialog.dismiss()
                }
                .setNegativeButton("Cancel", null)
                .show()
        }

        binding.languagePickerButton.setOnClickListener {
            val langs = PlaylistSource.languages
            val labels = (listOf("All Languages (Use Region)") + langs.map { it.label }).toTypedArray()
            val selected = activeLanguage?.let { langs.indexOf(it) + 1 } ?: 0
            MaterialAlertDialogBuilder(this)
                .setTitle("Filter by Language")
                .setSingleChoiceItems(labels, selected) { dialog, which ->
                    if (which == 0) {
                        activeLanguage = null
                        StreamFlixRepository.setPreferredPlaylist(this, currentSource)
                    } else {
                        val lang = langs[which - 1]
                        activeLanguage = lang
                        StreamFlixRepository.setPreferredPlaylist(this, lang)
                    }
                    resetFiltersAndReload()
                    dialog.dismiss()
                }
                .setNegativeButton("Cancel", null)
                .show()
        }
    }

    private fun resetFiltersAndReload() {
        updateFilterButtons()
        binding.searchEditText.setText("")
        searchQuery = ""
        binding.categoryChipGroup.check(R.id.catAll)
        selectedCategory = "all"
        loadActiveSource(forceRefresh = false)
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

    private fun setupSettingsTab() {
        binding.settingAutoSkip.isChecked = StreamFlixRepository.isAutoSkipEnabled(this)
        binding.settingAutoSkip.setOnCheckedChangeListener { _, checked ->
            StreamFlixRepository.setAutoSkipEnabled(this, checked)
        }

        binding.settingAutoPip.isChecked = StreamFlixRepository.isAutoPipEnabled(this)
        binding.settingAutoPip.setOnCheckedChangeListener { _, checked ->
            StreamFlixRepository.setAutoPipEnabled(this, checked)
        }

        binding.settingAutoCheckUpdates.isChecked = AppUpdater.isAutoCheckEnabled(this)
        binding.settingAutoCheckUpdates.setOnCheckedChangeListener { _, checked ->
            AppUpdater.setAutoCheckEnabled(this, checked)
        }

        binding.updateStatusText.text = "Current version: v${BuildConfig.VERSION_NAME}"
        binding.btnCheckUpdates.setOnClickListener {
            checkForUpdates(manual = true)
        }

        binding.btnClearPlaylistCache.setOnClickListener {
            StreamFlixRepository.clearPlaylistCache(this)
            updateCacheSummary()
            Toast.makeText(this, "Playlist cache cleared", Toast.LENGTH_SHORT).show()
        }

        binding.btnClearAllCache.setOnClickListener {
            StreamFlixRepository.clearAllCache(this)
            runCatching { imageLoader.memoryCache?.clear() }
            runCatching { imageLoader.diskCache?.clear() }
            updateCacheSummary()
            Toast.makeText(this, "All cache cleared", Toast.LENGTH_SHORT).show()
        }

        binding.btnClearHistorySettings.setOnClickListener {
            StreamFlixRepository.clearRecent(this)
            Toast.makeText(this, "Watch history cleared", Toast.LENGTH_SHORT).show()
        }

        binding.linkWebsite.setOnClickListener { openExternal("https://streamflix-watch.pages.dev/") }
        binding.linkGithubRepo.setOnClickListener { openExternal("https://github.com/chriz-3656/streamflix") }
        binding.linkReleases.setOnClickListener { openExternal("https://github.com/chriz-3656/streamflix/releases") }
        binding.linkEmail.setOnClickListener { openExternal("mailto:chrizmonsaji@proton.me") }
        binding.linkInstagram.setOnClickListener { openExternal("https://instagram.com/chriz__3656") }
        binding.linkDiscord.setOnClickListener {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("Discord", "chriz3656"))
            Toast.makeText(this, "Copied Discord handle: chriz3656", Toast.LENGTH_SHORT).show()
        }
    }

    private fun updateCacheSummary() {
        val playlistSize = StreamFlixRepository.formatBytes(StreamFlixRepository.getPlaylistCacheBytes(this))
        val imageSize = StreamFlixRepository.formatBytes(StreamFlixRepository.getImageCacheBytes(this))
        val totalSize = StreamFlixRepository.formatBytes(StreamFlixRepository.getTotalCacheBytes(this))
        binding.cacheSummaryText.text = "Playlists: $playlistSize  •  Logos: $imageSize  •  Total: $totalSize"
    }

    private fun openExternal(url: String) {
        runCatching {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        }.onFailure {
            Toast.makeText(this, "No app found to open link", Toast.LENGTH_SHORT).show()
        }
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
                R.id.nav_settings -> Tab.SETTINGS
                else -> Tab.CHANNELS
            }
            updateTabVisibility()
            true
        }
    }

    private fun updateTabVisibility() {
        binding.browseContainer.visibility = if (currentTab in listOf(Tab.CHANNELS, Tab.FAVORITES, Tab.RECENT)) View.VISIBLE else View.GONE
        binding.streamTabContainer.visibility = if (currentTab == Tab.STREAM) View.VISIBLE else View.GONE
        binding.settingsTabContainer.visibility = if (currentTab == Tab.SETTINGS) View.VISIBLE else View.GONE

        when (currentTab) {
            Tab.CHANNELS -> {
                binding.regionLangBar.visibility = View.VISIBLE
                binding.categoryScroll.visibility = View.VISIBLE
                binding.searchLayout.visibility = View.VISIBLE
                binding.clearRecentButton.visibility = View.GONE
                binding.channelCountPill.visibility = View.VISIBLE
                binding.headerTitle.setText(R.string.app_name)
                applyFiltersAsync()
            }

            Tab.FAVORITES -> {
                binding.regionLangBar.visibility = View.GONE
                binding.categoryScroll.visibility = View.GONE
                binding.searchLayout.visibility = View.GONE
                binding.clearRecentButton.visibility = View.GONE
                binding.channelCountPill.visibility = View.VISIBLE
                binding.headerTitle.setText(R.string.tab_favorites)
                refreshLocalTab()
            }

            Tab.RECENT -> {
                binding.regionLangBar.visibility = View.GONE
                binding.categoryScroll.visibility = View.GONE
                binding.searchLayout.visibility = View.GONE
                binding.clearRecentButton.visibility = View.VISIBLE
                binding.channelCountPill.visibility = View.VISIBLE
                binding.headerTitle.setText(R.string.tab_recent)
                refreshLocalTab()
            }

            Tab.STREAM -> {
                binding.clearRecentButton.visibility = View.GONE
                binding.channelCountPill.visibility = View.GONE
                binding.headerTitle.setText(R.string.direct_stream_title)
            }

            Tab.SETTINGS -> {
                binding.clearRecentButton.visibility = View.GONE
                binding.channelCountPill.visibility = View.GONE
                binding.headerTitle.setText(R.string.tab_settings)
                updateCacheSummary()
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

    private fun loadActiveSource(forceRefresh: Boolean) {
        loadJob?.cancel()
        val source = activeLanguage ?: currentSource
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
                if (currentTab == Tab.CHANNELS) applyFiltersAsync()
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
        StreamFlixRepository.setActivePlaylist(if (useCurrentList) displayedChannels else emptyList())
        StreamFlixRepository.addRecent(this, channel)
        startActivity(PlayerActivity.createIntent(this, channel))
    }

    private fun showPostUpdateChangelogIfNeeded() {
        val result = AppUpdater.consumePostUpdateChangelog(this, FALLBACK_CHANGELOG) ?: return
        val (version, notes) = result
        MaterialAlertDialogBuilder(this)
            .setTitle("What's New in v$version")
            .setMessage(notes)
            .setPositiveButton("Got it", null)
            .show()
    }

    private fun checkForUpdates(manual: Boolean) {
        binding.updateStatusText.text = "Checking for updates… (current v${BuildConfig.VERSION_NAME})"
        binding.btnCheckUpdates.isEnabled = false
        lifecycleScope.launch {
            val info = runCatching { AppUpdater.checkForUpdate() }.getOrNull()
            binding.btnCheckUpdates.isEnabled = true
            if (info == null) {
                binding.updateStatusText.text = "Up to date • v${BuildConfig.VERSION_NAME}"
                if (manual) {
                    Toast.makeText(this@MainActivity, "You're on the latest version (v${BuildConfig.VERSION_NAME})", Toast.LENGTH_SHORT).show()
                }
                return@launch
            }

            binding.updateStatusText.text = "Update available: v${info.versionName}"
            showUpdateAvailableDialog(info)
        }
    }

    private fun showUpdateAvailableDialog(info: UpdateInfo) {
        val sizeText = if (info.apkSizeBytes > 0) " (${StreamFlixRepository.formatBytes(info.apkSizeBytes)})" else ""
        val message = "A new version v${info.versionName}$sizeText is ready to install.\n\n" +
            "Your favorites, history, and settings are preserved — the downloaded APK is automatically removed after updating.\n\n" +
            "Changelog:\n${info.releaseNotes}"

        MaterialAlertDialogBuilder(this)
            .setTitle("Update Available • v${info.versionName}")
            .setMessage(message)
            .setPositiveButton("Download & Install") { _, _ -> startUpdateDownload(info) }
            .setNegativeButton("Later", null)
            .show()
    }

    private fun startUpdateDownload(info: UpdateInfo) {
        downloadJob?.cancel()
        val pad = (20 * resources.displayMetrics.density).toInt()
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad / 2)
        }
        val statusLabel = TextView(this).apply {
            text = "Starting download…"
            setTextColor(getColor(R.color.text_secondary))
        }
        val progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = false
            max = 100
            progress = 0
            setPadding(0, pad / 2, 0, 0)
        }
        container.addView(statusLabel)
        container.addView(progressBar)

        val dialog: AlertDialog = MaterialAlertDialogBuilder(this)
            .setTitle("Downloading v${info.versionName}")
            .setView(container)
            .setCancelable(false)
            .setNegativeButton("Cancel") { _, _ -> downloadJob?.cancel() }
            .show()

        downloadJob = lifecycleScope.launch {
            runCatching {
                AppUpdater.downloadApk(this@MainActivity, info) { done, total ->
                    if (total > 0) {
                        val pct = ((done * 100) / total).toInt().coerceIn(0, 100)
                        progressBar.isIndeterminate = false
                        progressBar.progress = pct
                        statusLabel.text = "$pct%  •  ${StreamFlixRepository.formatBytes(done)} / ${StreamFlixRepository.formatBytes(total)}"
                    } else {
                        progressBar.isIndeterminate = true
                        statusLabel.text = "Downloaded ${StreamFlixRepository.formatBytes(done)}"
                    }
                }
            }.onSuccess { apkFile ->
                dialog.dismiss()
                if (AppUpdater.canInstallPackages(this@MainActivity)) {
                    AppUpdater.launchInstaller(this@MainActivity, apkFile)
                } else {
                    pendingInstallApk = apkFile
                    MaterialAlertDialogBuilder(this@MainActivity)
                        .setTitle("Allow App Installs")
                        .setMessage("Enable \"Install unknown apps\" for StreamFlix to complete the update.")
                        .setPositiveButton("Open Settings") { _, _ ->
                            AppUpdater.openInstallPermissionSettings(this@MainActivity)
                        }
                        .setNegativeButton("Cancel") { _, _ ->
                            pendingInstallApk = null
                            AppUpdater.cleanupOldApks(this@MainActivity)
                        }
                        .show()
                }
            }.onFailure { err ->
                dialog.dismiss()
                AppUpdater.cleanupOldApks(this@MainActivity)
                Toast.makeText(
                    this@MainActivity,
                    "Update failed: ${err.localizedMessage ?: "canceled"}",
                    Toast.LENGTH_LONG
                ).show()
            }
        }
    }
}
