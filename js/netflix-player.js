(function () {
  'use strict';

  const U = window.StreamFlixUtils;

  class NetflixIPTVPlayer {
    constructor() {
      this.settings = U.loadSettings();
      this.channels = [];
      this.filteredChannels = [];
      this.currentChannelIndex = -1;
      this.currentChannel = null;
      this.sidebarMode = 'all'; // 'all' | 'favorites' | 'recent'
      this.isPlaying = false;
      this.isMuted = false;
      this.isYoutubeMode = false;
      this.currentHls = null;
      this.channelLoadToken = 0;
      this.autoSkipTimer = null;
      this.channelStartedAt = null;
      this.programTicker = null;
      this.sidebarChannelsView = [];
      this.sidebarVisibleCount = 0;
      this.sidebarChunkSize = 20;
      this.sidebarSearchTerm = '';
      this.pendingRequestedChannel = null;
      this.controlsHideTimer = null;
      this.controlsHideDelay = 4500;
      this.maxNetworkRetries = 1;
      this.channelStatusCache = U.loadStatusCache();
      this.statusProbeQueue = [];
      this.statusProbeInFlight = new Set();
      this.statusProbeWorkers = 0;
      this.maxStatusProbeWorkers = 3;
      this.relayEnabled = false;
      this.relayEndpoint = U.resolveRelayEndpoint();
      this.relayHealthEndpoint = U.resolveRelayHealthEndpoint(this.relayEndpoint);
      this.activePlaylistType = this.resolveDefaultPlaylistType();

      this.initializeElements();
      if (!this.videoPlayer) return;

      this.bindEvents();
      this.initializeMobileFeatures();
      this.setControlsOverlayVisible(true, true);
      this.captureUrlParameters();
      this.init();
    }

    async init() {
      // Await relay detection (bounded) before attempting requested stream playback
      await Promise.race([
        this.detectRelaySupport(),
        new Promise((resolve) => setTimeout(resolve, 2500))
      ]);
      await this.loadPlaylist(this.activePlaylistType);
    }

    resolveDefaultPlaylistType() {
      const fromUrl = new URLSearchParams(window.location.search).get('playlist');
      if (fromUrl && U.PLAYLISTS[fromUrl]) return fromUrl;
      return U.getPreferredPlaylist();
    }

    captureUrlParameters() {
      const urlParams = new URLSearchParams(window.location.search);
      const channelId = urlParams.get('channel');
      const streamUrl = U.sanitizeHttpUrl(urlParams.get('stream'));
      const name = urlParams.get('name');
      const group = urlParams.get('group');
      const logo = U.sanitizeHttpUrl(urlParams.get('logo'));

      if (channelId || streamUrl || name) {
        this.pendingRequestedChannel = { channelId, streamUrl, name, group, logo };
      }
    }

    applyPendingRequestedChannel() {
      if (!this.pendingRequestedChannel) return;
      const req = this.pendingRequestedChannel;
      this.pendingRequestedChannel = null;

      let targetIndex = -1;
      if (req.streamUrl) {
        targetIndex = this.channels.findIndex((c) => c.url === req.streamUrl);
      }
      if (targetIndex === -1 && req.channelId) {
        targetIndex = this.channels.findIndex((c) => c.id === req.channelId);
      }
      if (targetIndex === -1 && req.name) {
        const lower = req.name.toLowerCase();
        targetIndex = this.channels.findIndex((c) => c.name.toLowerCase() === lower);
      }

      if (targetIndex !== -1) {
        this.selectChannel(targetIndex);
        return;
      }

      if (req.streamUrl) {
        const fallback = {
          id: U.hashString(req.streamUrl),
          name: req.name || 'Custom Stream',
          group: req.group || 'Live',
          logo: req.logo || '',
          resolution: 'LIVE',
          url: req.streamUrl,
          playlist: this.activePlaylistType
        };
        this.currentChannelIndex = -1;
        this.currentChannel = fallback;
        this.updateChannelInfo(fallback);
        this.updateSidebarInfo(fallback);
        this.updateProgramPanel(fallback);
        this.loadChannel(fallback.url, fallback);
      }
    }

    initializeElements() {
      this.videoPlayer = document.getElementById('video-player');
      this.videoWrapper = document.querySelector('.video-wrapper');
      this.currentChannelName = document.getElementById('current-channel-name');
      this.currentChannelGroup = document.getElementById('current-channel-group');
      this.channelResolution = document.getElementById('channel-resolution');
      this.channelCategory = document.getElementById('channel-category');
      this.loadingOverlay = document.getElementById('loading');
      this.progressBar = document.getElementById('progress-fill');

      this.playPauseBtn = document.getElementById('play-pause');
      this.prevChannelBtn = document.getElementById('prev-channel');
      this.nextChannelBtn = document.getElementById('next-channel');
      this.volumeSlider = document.getElementById('volume-slider');
      this.muteToggleBtn = document.getElementById('mute-toggle');
      this.toggleSidebarBtn = document.getElementById('toggle-sidebar');
      this.closeSidebarBtn = document.getElementById('close-sidebar');
      this.fullscreenBtn = document.getElementById('fullscreen-toggle');
      this.pipBtn = document.getElementById('pip-toggle');
      this.theaterBtn = document.getElementById('theater-mode');
      this.backBtn = document.getElementById('back-to-home');

      this.sidebar = document.getElementById('sidebar');
      this.sidebarSearch = document.getElementById('sidebar-search');
      this.playerChannelList = document.getElementById('player-channel-list');
      this.channelCount = document.getElementById('channel-count');
      this.sidebarLoadMoreBtn = document.getElementById('sidebar-load-more');
      this.nowPlayingSection = document.querySelector('.now-playing');
      this.toggleNowPlayingBtn = document.getElementById('toggle-now-playing');
      this.playlistSelect = document.getElementById('playlist-select');
      this.sidebarChannelLogo = document.getElementById('sidebar-channel-logo');
      this.sidebarChannelName = document.getElementById('sidebar-channel-name');
      this.sidebarChannelInfo = document.getElementById('sidebar-channel-info');
      this.currentFavBtn = document.getElementById('current-fav-btn');
      this.programCurrentEl = document.getElementById('program-current');
      this.programSlotEl = document.getElementById('program-slot');
      this.programNextEl = document.getElementById('program-next');
      this.programRemainingEl = document.getElementById('program-remaining');
      this.programProgressFillEl = document.getElementById('program-progress-fill');
      this.sessionDurationEl = document.getElementById('session-duration');
      this.streamFormatEl = document.getElementById('stream-format');
      this.streamSourceEl = document.getElementById('stream-source');
      this.relayStatusEl = document.getElementById('relay-status-pill');

      this.playUrlBtn = document.getElementById('play-url-btn');
      this.favoritesBtn = document.getElementById('favorites-btn');
      this.recentBtn = document.getElementById('recent-btn');
      this.settingsBtn = document.getElementById('settings-btn');
      this.settingsModal = document.getElementById('settings-modal');
      this.settingsCloseBtn = document.getElementById('settings-close');
      this.settingAutoSkip = document.getElementById('setting-auto-skip');
      this.settingProbeStatus = document.getElementById('setting-probe-status');
      this.settingRelayMode = document.getElementById('setting-relay-mode');
      this.settingClearCache = document.getElementById('setting-clear-cache');

      this.youtubeContainer = document.createElement('div');
      this.youtubeContainer.id = 'youtube-player-container';
      this.youtubeContainer.className = 'youtube-container';
      this.youtubeContainer.style.display = 'none';
      if (this.videoWrapper) {
        this.videoWrapper.insertBefore(this.youtubeContainer, this.videoPlayer);
      }

      if (this.videoPlayer) {
        this.videoPlayer.volume = 0.8;
        this.lastVolume = 0.8;
        if (this.videoWrapper) this.videoWrapper.classList.add('is-paused');
      }
      if (this.volumeSlider) this.volumeSlider.value = 80;
      if (this.playlistSelect) this.playlistSelect.value = this.activePlaylistType;
      this.syncSettingsUI();
    }

    syncSettingsUI() {
      if (this.settingAutoSkip) this.settingAutoSkip.checked = this.settings.autoSkip;
      if (this.settingProbeStatus) this.settingProbeStatus.checked = this.settings.probeStatus;
      if (this.settingRelayMode) this.settingRelayMode.value = this.settings.relayMode;
      if (this.relayStatusEl) {
        this.relayStatusEl.textContent = this.relayEnabled ? 'Relay Ready' : 'Direct Mode';
        this.relayStatusEl.classList.toggle('online', this.relayEnabled);
      }
    }

    bindEvents() {
      if (this.backBtn) {
        this.backBtn.addEventListener('click', () => {
          window.location.href = './index.html';
        });
      }
      if (this.videoPlayer) {
        this.videoPlayer.addEventListener('play', () => this.onPlay());
        this.videoPlayer.addEventListener('pause', () => this.onPause());
        this.videoPlayer.addEventListener('error', () => this.onVideoError());
        this.videoPlayer.addEventListener('loadstart', () => this.showLoading(true));
        this.videoPlayer.addEventListener('canplay', () => {
          this.showLoading(false);
          this.setControlsOverlayVisible(true, true);
        });
        this.videoPlayer.addEventListener('timeupdate', () => this.updateProgress());
      }

      if (this.playPauseBtn) this.playPauseBtn.addEventListener('click', () => this.togglePlayPause());
      if (this.prevChannelBtn) this.prevChannelBtn.addEventListener('click', () => this.previousChannel());
      if (this.nextChannelBtn) this.nextChannelBtn.addEventListener('click', () => this.nextChannel());
      if (this.volumeSlider) this.volumeSlider.addEventListener('input', (e) => this.setVolume(e.target.value));
      if (this.muteToggleBtn) this.muteToggleBtn.addEventListener('click', () => this.toggleMute());
      if (this.fullscreenBtn) this.fullscreenBtn.addEventListener('click', () => this.toggleFullscreen());
      if (this.pipBtn) this.pipBtn.addEventListener('click', () => this.togglePiP());
      if (this.theaterBtn) this.theaterBtn.addEventListener('click', () => this.toggleTheaterMode());

      if (this.toggleSidebarBtn) this.toggleSidebarBtn.addEventListener('click', () => this.toggleSidebar());
      if (this.closeSidebarBtn) this.closeSidebarBtn.addEventListener('click', () => this.toggleSidebar(false));
      if (this.toggleNowPlayingBtn) this.toggleNowPlayingBtn.addEventListener('click', () => this.toggleNowPlaying());
      if (this.playlistSelect) {
        this.playlistSelect.addEventListener('change', (e) => {
          if (this.sidebarSearch) this.sidebarSearch.value = '';
          this.sidebarSearchTerm = '';
          this.sidebarMode = 'all';
          this.syncQuickActionButtons();
          this.loadPlaylist(e.target.value);
        });
      }
      if (this.sidebarSearch) {
        let timer = null;
        this.sidebarSearch.addEventListener('input', (e) => {
          clearTimeout(timer);
          const value = e.target.value;
          timer = setTimeout(() => this.filterPlayerChannels(value), 120);
        });
      }
      if (this.sidebarLoadMoreBtn) {
        this.sidebarLoadMoreBtn.addEventListener('click', () => this.loadMoreSidebarChannels());
      }
      if (this.currentFavBtn) {
        this.currentFavBtn.addEventListener('click', () => {
          if (!this.currentChannel) return;
          const added = U.toggleFavorite({ ...this.currentChannel, playlist: this.currentChannel.playlist || this.activePlaylistType });
          this.updateCurrentFavButton(added);
          if (this.sidebarMode === 'favorites') this.refreshSidebarSource();
        });
      }

      if (this.playUrlBtn) this.playUrlBtn.addEventListener('click', () => this.promptForCustomUrl());
      if (this.favoritesBtn) {
        this.favoritesBtn.addEventListener('click', () => {
          this.sidebarMode = this.sidebarMode === 'favorites' ? 'all' : 'favorites';
          this.syncQuickActionButtons();
          this.refreshSidebarSource();
        });
      }
      if (this.recentBtn) {
        this.recentBtn.addEventListener('click', () => {
          this.sidebarMode = this.sidebarMode === 'recent' ? 'all' : 'recent';
          this.syncQuickActionButtons();
          this.refreshSidebarSource();
        });
      }
      if (this.settingsBtn) {
        this.settingsBtn.addEventListener('click', () => this.toggleSettingsModal(true));
      }
      if (this.settingsCloseBtn) {
        this.settingsCloseBtn.addEventListener('click', () => this.toggleSettingsModal(false));
      }
      if (this.settingsModal) {
        this.settingsModal.addEventListener('click', (e) => {
          if (e.target === this.settingsModal) this.toggleSettingsModal(false);
        });
      }
      if (this.settingAutoSkip) {
        this.settingAutoSkip.addEventListener('change', (e) => {
          this.settings = U.saveSettings({ autoSkip: e.target.checked });
        });
      }
      if (this.settingProbeStatus) {
        this.settingProbeStatus.addEventListener('change', (e) => {
          this.settings = U.saveSettings({ probeStatus: e.target.checked });
          this.renderPlayerChannelList(this.sidebarChannelsView);
        });
      }
      if (this.settingRelayMode) {
        this.settingRelayMode.addEventListener('change', (e) => {
          this.settings = U.saveSettings({ relayMode: e.target.value });
          if (this.currentChannel) {
            this.loadChannel(this.currentChannel.url, this.currentChannel);
          }
        });
      }
      if (this.settingClearCache) {
        this.settingClearCache.addEventListener('click', () => {
          U.clearAllCaches();
          this.channelStatusCache = {};
          this.showError('Cache cleared.', 'info');
          this.loadPlaylist(this.activePlaylistType, { forceRefresh: true });
        });
      }

      if (this.videoWrapper) {
        this.videoWrapper.addEventListener('mousemove', () => this.setControlsOverlayVisible(true, true));
        this.videoWrapper.addEventListener('touchstart', () => this.setControlsOverlayVisible(true, true), { passive: true });
        this.videoWrapper.addEventListener('click', (e) => {
          if (e.target.closest('button, input, .sidebar, a, select, .modal-card')) return;
          if (e.target === this.videoPlayer) {
            this.toggleControlsOverlay();
          } else {
            this.setControlsOverlayVisible(true, true);
          }
        });
      }

      document.addEventListener('keydown', (e) => this.handleKeyboard(e));
      document.addEventListener('fullscreenchange', () => this.onFullscreenChange());
      document.addEventListener('webkitfullscreenchange', () => this.onFullscreenChange());

      window.addEventListener('scroll', () => {
        const navbar = document.querySelector('.player-navbar');
        if (navbar) navbar.classList.toggle('scrolled', window.scrollY > 40);
      }, { passive: true });
    }

    syncQuickActionButtons() {
      if (this.favoritesBtn) this.favoritesBtn.classList.toggle('active', this.sidebarMode === 'favorites');
      if (this.recentBtn) this.recentBtn.classList.toggle('active', this.sidebarMode === 'recent');
    }

    toggleSettingsModal(open) {
      if (!this.settingsModal) return;
      this.settingsModal.classList.toggle('open', open);
    }

    async detectRelaySupport() {
      try {
        const response = await fetch(this.relayHealthEndpoint, { cache: 'no-store' });
        this.relayEnabled = response.ok;
      } catch {
        this.relayEnabled = false;
      }
      this.syncSettingsUI();
    }

    async loadPlaylist(type, options = {}) {
      const { forceRefresh = false } = options;
      const selectedType = U.PLAYLISTS[type] ? type : 'global';
      const meta = U.PLAYLISTS[selectedType];
      this.activePlaylistType = selectedType;
      U.setPreferredPlaylist(selectedType);
      if (this.playlistSelect) this.playlistSelect.value = selectedType;

      this.showLoading(true);
      try {
        let parsed = null;
        if (!forceRefresh) {
          parsed = U.loadCachedPlaylist(selectedType);
        }
        if (!parsed) {
          const response = await fetch(meta.url, { cache: forceRefresh ? 'no-cache' : 'default' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const text = await response.text();
          parsed = U.parseM3U(text, selectedType);
          U.saveCachedPlaylist(selectedType, parsed);
        }

        this.channels = parsed;
        this.filteredChannels = [...parsed];
        this.refreshSidebarSource();
        this.applyPendingRequestedChannel();
      } catch (error) {
        this.showError(`Failed to load ${meta.label} playlist: ${error.message}`);
      } finally {
        this.showLoading(false);
      }
    }

    refreshSidebarSource() {
      let base = this.channels;
      if (this.sidebarMode === 'favorites') {
        base = U.getFavorites();
      } else if (this.sidebarMode === 'recent') {
        base = U.getRecentChannels();
      }
      const term = this.sidebarSearchTerm;
      this.filteredChannels = term
        ? base.filter((c) => (c.name || '').toLowerCase().includes(term) || (c.group || '').toLowerCase().includes(term))
        : [...base];
      this.sidebarVisibleCount = Math.min(this.sidebarChunkSize, this.filteredChannels.length);
      this.renderPlayerChannelList(this.filteredChannels);
    }

    filterPlayerChannels(searchTerm) {
      this.sidebarSearchTerm = (searchTerm || '').trim().toLowerCase();
      this.refreshSidebarSource();
      if (this.playerChannelList) this.playerChannelList.scrollTop = 0;
    }

    loadMoreSidebarChannels() {
      if (this.sidebarVisibleCount >= this.sidebarChannelsView.length) return;
      this.sidebarVisibleCount = Math.min(
        this.sidebarVisibleCount + this.sidebarChunkSize,
        this.sidebarChannelsView.length
      );
      this.renderPlayerChannelList(this.sidebarChannelsView);
    }

    updateSidebarLoadMoreButton() {
      if (!this.sidebarLoadMoreBtn) return;
      const remaining = this.sidebarChannelsView.length - this.sidebarVisibleCount;
      if (remaining > 0) {
        this.sidebarLoadMoreBtn.style.display = 'inline-flex';
        this.sidebarLoadMoreBtn.textContent = `Load More (${remaining})`;
      } else {
        this.sidebarLoadMoreBtn.style.display = 'none';
      }
    }

    renderPlayerChannelList(channels) {
      if (!this.playerChannelList) return;
      this.sidebarChannelsView = channels;
      const visible = channels.slice(0, this.sidebarVisibleCount || channels.length);

      this.playerChannelList.innerHTML = '';
      if (this.channelCount) this.channelCount.textContent = String(channels.length);

      if (channels.length === 0) {
        const empty = U.createSafeElement('div', 'no-channels-message');
        empty.appendChild(U.createSafeElement('i', 'fas fa-search'));
        const label =
          this.sidebarMode === 'favorites'
            ? 'No favorites saved yet'
            : this.sidebarMode === 'recent'
              ? 'No recently watched channels'
              : 'No channels found';
        empty.appendChild(U.createSafeElement('p', '', label));
        this.playerChannelList.appendChild(empty);
        this.updateSidebarLoadMoreButton();
        return;
      }

      const frag = document.createDocumentFragment();
      visible.forEach((channel) => {
        const isActive = this.currentChannel && this.currentChannel.url === channel.url;
        const item = U.createSafeElement('div', `channel-list-item${isActive ? ' active' : ''}`);

        const logoWrap = U.createSafeElement('div', 'channel-logo-small');
        logoWrap.style.background = U.getGroupColor(channel.group);
        const initialSpan = U.createSafeElement('span', '', (channel.name || 'T').charAt(0).toUpperCase());
        logoWrap.appendChild(initialSpan);

        const safeLogo = U.sanitizeHttpUrl(channel.logo);
        if (safeLogo) {
          const img = document.createElement('img');
          img.src = safeLogo;
          img.alt = '';
          img.loading = 'lazy';
          img.referrerPolicy = 'no-referrer';
          img.addEventListener('error', () => img.remove());
          logoWrap.appendChild(img);
        }

        const info = U.createSafeElement('div', 'channel-info-small');
        info.append(
          U.createSafeElement('h5', '', channel.name || 'Unknown Channel'),
          U.createSafeElement('p', '', channel.group || 'General')
        );

        item.append(logoWrap, info);

        if (this.settings.probeStatus) {
          const status = this.getChannelStatus(channel.url);
          const badge = U.createSafeElement('span', `channel-live-badge status-${status}`);
          badge.dataset.channelKey = U.hashString(channel.url || '');
          badge.textContent = status === 'live' ? 'LIVE' : status === 'dead' ? 'OFF' : '...';
          item.appendChild(badge);
        }

        if (isActive) {
          const indicator = U.createSafeElement('div', 'play-indicator');
          indicator.appendChild(U.createSafeElement('i', 'fas fa-play'));
          item.appendChild(indicator);
        }

        item.addEventListener('click', () => this.playChannelObject(channel));
        frag.appendChild(item);
      });

      this.playerChannelList.appendChild(frag);
      this.updateSidebarLoadMoreButton();
      this.queueStatusChecks(visible.slice(0, 16));
    }

    playChannelObject(channel) {
      if (!channel || !channel.url) return;
      const realIndex = this.channels.findIndex((c) => c.url === channel.url);
      this.currentChannelIndex = realIndex;
      this.currentChannel = channel;
      U.addRecentChannel({ ...channel, playlist: channel.playlist || this.activePlaylistType });
      this.updateChannelInfo(channel);
      this.updateSidebarInfo(channel);
      this.updateProgramPanel(channel);
      this.renderPlayerChannelList(this.sidebarChannelsView);
      this.loadChannel(channel.url, channel);
    }

    selectChannel(realIndex) {
      if (realIndex < 0 || realIndex >= this.channels.length) return;
      this.playChannelObject(this.channels[realIndex]);
    }

    updateChannelInfo(channel) {
      if (this.currentChannelName) this.currentChannelName.textContent = channel.name || 'Channel';
      if (this.currentChannelGroup) this.currentChannelGroup.textContent = channel.group || 'General';
      if (this.channelResolution) this.channelResolution.textContent = channel.resolution || 'LIVE';
      if (this.channelCategory) this.channelCategory.textContent = 'LIVE';
      this.updateCurrentFavButton(U.isFavorite(channel.url));
    }

    updateCurrentFavButton(active) {
      if (!this.currentFavBtn) return;
      this.currentFavBtn.style.display = this.currentChannel ? 'inline-flex' : 'none';
      this.currentFavBtn.classList.toggle('active', active);
      const icon = this.currentFavBtn.querySelector('i');
      if (icon) icon.className = active ? 'fas fa-heart' : 'far fa-heart';
    }

    updateSidebarInfo(channel) {
      if (this.sidebarChannelName) this.sidebarChannelName.textContent = channel.name || 'Channel';
      if (this.sidebarChannelInfo) {
        this.sidebarChannelInfo.textContent = `${channel.group || 'General'} • ${channel.resolution || 'LIVE'}`;
      }
      if (this.sidebarChannelLogo) {
        const safeLogo = U.sanitizeHttpUrl(channel.logo);
        if (safeLogo) {
          this.sidebarChannelLogo.src = safeLogo;
          this.sidebarChannelLogo.style.display = 'block';
          this.sidebarChannelLogo.onerror = () => {
            this.sidebarChannelLogo.style.display = 'none';
          };
        } else {
          this.sidebarChannelLogo.style.display = 'none';
        }
      }
    }

    updateProgramPanel(channel) {
      this.currentSidebarChannel = channel;
      this.channelStartedAt = Date.now();
      this.renderProgramPanel();
      if (this.programTicker) clearInterval(this.programTicker);
      this.programTicker = setInterval(() => this.renderProgramPanel(), 1000);
    }

    renderProgramPanel() {
      const channel = this.currentSidebarChannel;
      if (!channel) return;
      const now = new Date();
      const slotStart = new Date(now);
      slotStart.setMinutes(0, 0, 0);
      const slotEnd = new Date(slotStart.getTime() + 3600000);
      const progress = Math.max(0, Math.min(100, ((now.getTime() - slotStart.getTime()) / 3600000) * 100));
      const remainingMin = Math.max(0, Math.ceil((slotEnd.getTime() - now.getTime()) / 60000));

      if (this.programCurrentEl) this.programCurrentEl.textContent = this.getEstimatedProgramTitle(channel, 0);
      if (this.programSlotEl) this.programSlotEl.textContent = `${this.formatTime(slotStart)} - ${this.formatTime(slotEnd)}`;
      if (this.programNextEl) this.programNextEl.textContent = this.getEstimatedProgramTitle(channel, 1);
      if (this.programRemainingEl) this.programRemainingEl.textContent = `Remaining: ${remainingMin}m`;
      if (this.programProgressFillEl) this.programProgressFillEl.style.width = `${progress}%`;
      if (this.sessionDurationEl) this.sessionDurationEl.textContent = this.formatDuration(Date.now() - (this.channelStartedAt || Date.now()));
      if (this.streamFormatEl) this.streamFormatEl.textContent = this.getStreamFormat(channel.url);
      if (this.streamSourceEl) this.streamSourceEl.textContent = this.getSourceHost(channel.url);
    }

    getEstimatedProgramTitle(channel, offset) {
      const group = (channel.group || 'General').toLowerCase();
      let pool = ['Live Broadcast', 'Special Program', 'Prime Slot', 'Featured Stream'];
      if (group.includes('news') || group.includes('tg')) pool = ['Live Bulletin', 'Prime Debate', 'Top Headlines', 'Breaking Desk'];
      else if (group.includes('sport')) pool = ['Live Match Center', 'Sports Roundup', 'Highlights Show', 'Post Match Analysis'];
      else if (group.includes('music') || group.includes('radio')) pool = ['Music Mix Live', 'Top Charts', 'Retro Beats', 'Live Requests'];
      else if (group.includes('movie') || group.includes('cine')) pool = ['Movie Showcase', 'Cinema Express', 'Blockbuster Hour', 'Late Night Cinema'];
      else if (group.includes('kid') || group.includes('cartoon')) pool = ['Kids Fun Time', 'Cartoon Express', 'Family Hour', 'Adventure Time'];
      const hash = (channel.name || '').split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
      return pool[(new Date().getHours() + hash + offset) % pool.length];
    }

    formatTime(d) {
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }

    formatDuration(ms) {
      const total = Math.max(0, Math.floor(ms / 1000));
      return [
        Math.floor(total / 3600),
        Math.floor((total % 3600) / 60),
        total % 60
      ].map((n) => String(n).padStart(2, '0')).join(':');
    }

    getStreamFormat(url = '') {
      if (U.isYoutubeUrl(url)) return 'YouTube Live';
      const clean = url.split('?')[0].toLowerCase();
      if (clean.includes('.m3u8')) return 'HLS (.m3u8)';
      if (clean.includes('.mp4')) return 'MP4';
      if (clean.includes('.ts')) return 'MPEG-TS';
      if (clean.includes('.webm')) return 'WebM';
      if (clean.includes('relinker')) return 'Redirect / HLS';
      return 'Live Stream';
    }

    getSourceHost(url = '') {
      try {
        return new URL(url).hostname || '--';
      } catch {
        return '--';
      }
    }

    cancelAutoSkip() {
      if (this.autoSkipTimer) {
        clearTimeout(this.autoSkipTimer);
        this.autoSkipTimer = null;
      }
    }

    scheduleAutoSkip() {
      this.cancelAutoSkip();
      if (!this.settings.autoSkip || this.channels.length < 2) return;
      this.autoSkipTimer = setTimeout(() => {
        this.autoSkipTimer = null;
        this.nextChannel();
      }, 2500);
    }

    loadChannel(url, channel = null, options = {}) {
      this.cancelAutoSkip();
      const safeUrl = U.sanitizeHttpUrl(url);
      if (!safeUrl) {
        this.showLoading(false);
        this.showError('Invalid stream URL.');
        return;
      }

      if (U.isYoutubeUrl(safeUrl)) {
        this.loadYoutubeChannel(safeUrl);
        return;
      }

      this.isYoutubeMode = false;
      if (this.youtubeContainer) {
        this.youtubeContainer.style.display = 'none';
        this.youtubeContainer.innerHTML = '';
      }
      this.videoPlayer.style.display = 'block';
      this.showLoading(true);

      const {
        forceDirect = false,
        forceRelay = false,
        allowFallback = true
      } = options;

      const relayRequired = this.requiresRelay(safeUrl);
      const relayMode = this.settings.relayMode;
      let usingRelay = false;

      if (forceRelay && this.relayEnabled) {
        usingRelay = true;
      } else if (!forceDirect && this.relayEnabled && relayMode !== 'off') {
        if (relayMode === 'always' || relayRequired || this.isElectron()) {
          usingRelay = true;
        }
      }

      if (relayRequired && !usingRelay) {
        this.showLoading(false);
        this.showError('This channel uses HTTP and requires the relay on HTTPS pages.');
        return;
      }

      const playbackUrl = usingRelay ? U.buildRelayUrl(safeUrl, this.relayEndpoint) : safeUrl;
      const video = this.videoPlayer;
      const loadToken = ++this.channelLoadToken;
      let networkRetries = 0;

      video.pause();
      if (this.currentHls) {
        this.currentHls.destroy();
        this.currentHls = null;
      }

      if (window.Hls && window.Hls.isSupported()) {
        const hls = new window.Hls({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 60
        });
        this.currentHls = hls;
        hls.loadSource(playbackUrl);
        hls.attachMedia(video);

        hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
          if (loadToken !== this.channelLoadToken || hls !== this.currentHls) return;
          const p = video.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (loadToken === this.channelLoadToken) this.showLoading(false);
            }).catch((err) => {
              if (loadToken !== this.channelLoadToken) return;
              if (err && err.name === 'AbortError') return;
              this.showLoading(false);
            });
          } else {
            this.showLoading(false);
          }
        });

        hls.on(window.Hls.Events.ERROR, (_event, data) => {
          if (loadToken !== this.channelLoadToken || !data || !data.fatal) return;
          const responseCode = data.response ? data.response.code : null;

          if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
            if (allowFallback && !usingRelay && this.relayEnabled && relayMode !== 'off') {
              this.loadChannel(safeUrl, channel, { forceRelay: true, allowFallback: false });
              return;
            }
            if (allowFallback && usingRelay && !relayRequired && (responseCode === 401 || responseCode === 403 || responseCode === 404 || responseCode >= 500)) {
              this.loadChannel(safeUrl, channel, { forceDirect: true, allowFallback: false });
              return;
            }
            if (networkRetries < this.maxNetworkRetries) {
              networkRetries += 1;
              hls.startLoad();
              return;
            }
          } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
            return;
          }

          this.showLoading(false);
          this.showError(this.classifyErrorMessage(data, safeUrl, channel));
          this.scheduleAutoSkip();
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = playbackUrl;
        video.addEventListener('loadedmetadata', () => {
          if (loadToken !== this.channelLoadToken) return;
          const p = video.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
          this.showLoading(false);
        }, { once: true });
      } else {
        this.showLoading(false);
        this.showError('HLS streams are not supported in this browser.');
      }
    }

    classifyErrorMessage(data, streamUrl, channel) {
      const name = (channel && channel.name) || 'This channel';
      const code = data && data.response ? data.response.code : null;
      const details = String((data && data.details) || '').toLowerCase();
      if (this.requiresRelay(streamUrl) && !this.relayEnabled) {
        return `${name} uses HTTP-only and cannot play directly on HTTPS.`;
      }
      if (code === 401 || code === 403) {
        return `${name} denied access (${code}). It may be geo-blocked or blocking relay IPs.`;
      }
      if (details.includes('manifestloadtimeout')) {
        return `${name} timed out while loading.`;
      }
      if (details.includes('manifestloaderror') && (code === 0 || code === null)) {
        return `${name} was blocked by CORS or network error.`;
      }
      return `${name} failed to load. Stream may be offline or geo-restricted.`;
    }

    loadYoutubeChannel(url) {
      const match = url.match(/^.*(youtu\.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=)([^#&?]*).*/);
      const videoId = match && match[2] && match[2].length === 11 ? match[2] : null;
      if (!videoId) {
        this.showError('Invalid YouTube URL.');
        this.showLoading(false);
        return;
      }

      if (this.currentHls) {
        this.currentHls.destroy();
        this.currentHls = null;
      }
      this.videoPlayer.pause();
      this.videoPlayer.style.display = 'none';
      this.isYoutubeMode = true;
      this.isPlaying = true;

      if (this.youtubeContainer) {
        this.youtubeContainer.innerHTML = '';
        const iframe = document.createElement('iframe');
        iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?autoplay=1&controls=1&rel=0&playsinline=1`;
        iframe.title = 'YouTube video player';
        iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
        iframe.allowFullscreen = true;
        iframe.style.width = '100%';
        iframe.style.height = '100%';
        iframe.style.border = '0';
        this.youtubeContainer.appendChild(iframe);
        this.youtubeContainer.style.display = 'block';
      }

      this.showLoading(false);
      this.setControlsOverlayVisible(true, true);
    }

    requiresRelay(url) {
      return window.location.protocol === 'https:' && /^http:\/\//i.test(url || '');
    }

    isElectron() {
      return Boolean(window.streamflixDesktop) || /Electron/i.test(navigator.userAgent);
    }

    togglePlayPause() {
      if (this.isYoutubeMode) {
        this.showError('Use the YouTube player controls directly for YouTube streams.', 'info');
        return;
      }
      if (this.videoPlayer.paused) {
        const p = this.videoPlayer.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } else {
        this.videoPlayer.pause();
      }
    }

    previousChannel() {
      if (this.channels.length === 0) return;
      const idx = this.currentChannelIndex <= 0 ? this.channels.length - 1 : this.currentChannelIndex - 1;
      this.selectChannel(idx);
    }

    nextChannel() {
      if (this.channels.length === 0) return;
      const idx = this.currentChannelIndex >= this.channels.length - 1 ? 0 : this.currentChannelIndex + 1;
      this.selectChannel(idx);
    }

    setVolume(value) {
      if (this.isYoutubeMode) return;
      const vol = Math.max(0, Math.min(1, Number(value) / 100));
      this.videoPlayer.volume = vol;
      this.lastVolume = vol;
      this.isMuted = vol === 0;
      if (this.muteToggleBtn) {
        this.muteToggleBtn.innerHTML = this.isMuted
          ? '<i class="fas fa-volume-mute"></i>'
          : '<i class="fas fa-volume-up"></i>';
      }
    }

    toggleMute() {
      if (this.isYoutubeMode) return;
      if (this.isMuted) {
        const restore = this.lastVolume > 0 ? this.lastVolume : 0.8;
        this.videoPlayer.volume = restore;
        if (this.volumeSlider) this.volumeSlider.value = String(Math.round(restore * 100));
        this.isMuted = false;
      } else {
        this.lastVolume = this.videoPlayer.volume;
        this.videoPlayer.volume = 0;
        if (this.volumeSlider) this.volumeSlider.value = '0';
        this.isMuted = true;
      }
      if (this.muteToggleBtn) {
        this.muteToggleBtn.innerHTML = this.isMuted
          ? '<i class="fas fa-volume-mute"></i>'
          : '<i class="fas fa-volume-up"></i>';
      }
    }

    adjustVolume(delta) {
      if (!this.volumeSlider || this.isYoutubeMode) return;
      const next = Math.max(0, Math.min(100, Number(this.volumeSlider.value) + delta));
      this.volumeSlider.value = String(next);
      this.setVolume(next);
    }

    updateProgress() {
      if (!this.progressBar || !Number.isFinite(this.videoPlayer.duration) || this.videoPlayer.duration <= 0) return;
      this.progressBar.style.width = `${(this.videoPlayer.currentTime / this.videoPlayer.duration) * 100}%`;
    }

    isSidebarOpen() {
      return Boolean(this.sidebar && this.sidebar.classList.contains('open'));
    }

    toggleSidebar(forceOpen = null) {
      if (!this.sidebar) return;
      const open = typeof forceOpen === 'boolean' ? forceOpen : !this.isSidebarOpen();
      this.sidebar.classList.toggle('open', open);
      if (open && this.sidebarSearch) {
        setTimeout(() => this.sidebarSearch.focus(), 60);
      }
    }

    toggleNowPlaying() {
      if (!this.nowPlayingSection || !this.toggleNowPlayingBtn) return;
      const collapsed = this.nowPlayingSection.classList.toggle('collapsed');
      const icon = this.toggleNowPlayingBtn.querySelector('i');
      if (icon) icon.className = collapsed ? 'fas fa-chevron-down' : 'fas fa-chevron-up';
    }

    toggleControlsOverlay() {
      if (!this.videoWrapper) return;
      const visible = this.videoWrapper.classList.contains('show-controls');
      this.setControlsOverlayVisible(!visible, !visible);
    }

    setControlsOverlayVisible(visible, autoHide = false) {
      if (!this.videoWrapper) return;
      this.videoWrapper.classList.toggle('show-controls', visible);
      if (this.controlsHideTimer) {
        clearTimeout(this.controlsHideTimer);
        this.controlsHideTimer = null;
      }
      if (visible && autoHide) {
        this.controlsHideTimer = setTimeout(() => {
          if (this.videoWrapper) this.videoWrapper.classList.remove('show-controls');
          this.controlsHideTimer = null;
        }, this.controlsHideDelay);
      }
    }

    handleKeyboard(event) {
      if (event.key === 'Escape') {
        if (this.settingsModal && this.settingsModal.classList.contains('open')) {
          this.toggleSettingsModal(false);
          return;
        }
        if (this.isSidebarOpen()) {
          this.toggleSidebar(false);
          return;
        }
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
          return;
        }
      }

      if (this.isSidebarOpen() || (this.settingsModal && this.settingsModal.classList.contains('open'))) {
        return;
      }

      const active = document.activeElement;
      if (active && (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) || active.isContentEditable)) {
        return;
      }

      const key = event.key;
      if ([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'm', 'M', 'f', 'F', 'p', 'P', 't', 'T'].includes(key)) {
        event.preventDefault();
      }

      switch (key) {
        case ' ': this.togglePlayPause(); break;
        case 'ArrowLeft': this.previousChannel(); break;
        case 'ArrowRight': this.nextChannel(); break;
        case 'ArrowUp': this.adjustVolume(5); break;
        case 'ArrowDown': this.adjustVolume(-5); break;
        case 'm': case 'M': this.toggleMute(); break;
        case 'f': case 'F': this.toggleFullscreen(); break;
        case 'p': case 'P': this.togglePiP(); break;
        case 't': case 'T': this.toggleTheaterMode(); break;
      }
    }

    onFullscreenChange() {
      const fs = Boolean(document.fullscreenElement);
      document.body.classList.toggle('fullscreen-active', fs);
      const icon = this.fullscreenBtn && this.fullscreenBtn.querySelector('i');
      if (icon) icon.className = fs ? 'fas fa-compress' : 'fas fa-expand';
    }

    toggleFullscreen() {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        document.exitFullscreen().catch(() => {});
      }
    }

    async togglePiP() {
      if (this.isYoutubeMode || !document.pictureInPictureEnabled) {
        this.showError('Picture-in-Picture is not available for this stream.');
        return;
      }
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
          if (this.pipBtn) this.pipBtn.classList.remove('active');
        } else {
          await this.videoPlayer.requestPictureInPicture();
          if (this.pipBtn) this.pipBtn.classList.add('active');
        }
      } catch {
        this.showError('Unable to toggle Picture-in-Picture.');
      }
    }

    toggleTheaterMode() {
      document.body.classList.toggle('theater-mode');
      if (this.theaterBtn) this.theaterBtn.classList.toggle('active', document.body.classList.contains('theater-mode'));
    }

    promptForCustomUrl() {
      const raw = prompt('Enter a stream URL (YouTube, .m3u8, .mp4, etc.):');
      if (!raw) return;
      const cleanUrl = U.sanitizeHttpUrl(raw);
      if (!cleanUrl) {
        this.showError('Please enter a valid http:// or https:// URL.');
        return;
      }
      this.playChannelObject({
        id: U.hashString(cleanUrl),
        name: 'Custom Stream',
        group: 'User Input',
        logo: '',
        resolution: 'LIVE',
        url: cleanUrl,
        playlist: this.activePlaylistType
      });
      if (window.innerWidth <= 768) this.toggleSidebar(false);
    }

    getChannelStatus(url) {
      const entry = this.channelStatusCache[url];
      if (!entry) return 'checking';
      if (Date.now() - entry.checkedAt > U.STATUS_TTL_MS) return 'checking';
      return entry.state === 'live' ? 'live' : 'dead';
    }

    queueStatusChecks(channels) {
      if (!this.settings.probeStatus || !Array.isArray(channels)) return;
      channels.forEach((ch) => {
        if (!ch || !ch.url) return;
        if (U.isYoutubeUrl(ch.url)) {
          this.setChannelStatus(ch.url, 'live');
          return;
        }
        const entry = this.channelStatusCache[ch.url];
        if ((entry && Date.now() - entry.checkedAt <= U.STATUS_TTL_MS) || this.statusProbeInFlight.has(ch.url)) {
          return;
        }
        this.statusProbeInFlight.add(ch.url);
        this.statusProbeQueue.push(ch.url);
      });
      this.runStatusWorkers();
    }

    runStatusWorkers() {
      while (this.statusProbeWorkers < this.maxStatusProbeWorkers && this.statusProbeQueue.length > 0) {
        const url = this.statusProbeQueue.shift();
        this.statusProbeWorkers += 1;
        this.probeChannelStatus(url)
          .catch(() => this.setChannelStatus(url, 'dead'))
          .finally(() => {
            this.statusProbeWorkers -= 1;
            this.statusProbeInFlight.delete(url);
            this.runStatusWorkers();
          });
      }
    }

    async probeChannelStatus(url) {
      const isMixed = this.requiresRelay(url);
      const useRelay = this.relayEnabled && (this.settings.relayMode === 'always' || isMixed);
      const target = useRelay ? U.buildRelayUrl(url, this.relayEndpoint) : isMixed ? null : url;
      if (!target) {
        this.setChannelStatus(url, 'dead');
        return;
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      try {
        let res = await fetch(target, { method: 'HEAD', cache: 'no-store', signal: controller.signal });
        if (res.status === 405 || res.status === 501) {
          res = await fetch(target, {
            method: 'GET',
            headers: { Range: 'bytes=0-0' },
            cache: 'no-store',
            signal: controller.signal
          });
        }
        this.setChannelStatus(url, res.ok || res.status === 206 ? 'live' : 'dead');
      } catch {
        this.setChannelStatus(url, 'dead');
      } finally {
        clearTimeout(timeoutId);
      }
    }

    setChannelStatus(url, state) {
      this.channelStatusCache[url] = { state, checkedAt: Date.now() };
      const pruned = U.pruneStatusCache(this.channelStatusCache);
      this.channelStatusCache = pruned;
      U.safeSetJson(U.STORAGE_KEYS.statusCache, pruned);

      const key = U.hashString(url || '');
      document.querySelectorAll(`.channel-live-badge[data-channel-key="${key}"]`).forEach((badge) => {
        badge.classList.remove('status-live', 'status-dead', 'status-checking');
        badge.classList.add(`status-${state}`);
        badge.textContent = state === 'live' ? 'LIVE' : state === 'dead' ? 'OFF' : '...';
      });
    }

    onPlay() {
      this.isPlaying = true;
      if (this.videoWrapper) this.videoWrapper.classList.remove('is-paused');
      this.setControlsOverlayVisible(true, true);
      const icon = this.playPauseBtn && this.playPauseBtn.querySelector('i');
      if (icon) icon.className = 'fas fa-pause';
      this.showLoading(false);
    }

    onPause() {
      this.isPlaying = false;
      if (this.videoWrapper) this.videoWrapper.classList.add('is-paused');
      this.setControlsOverlayVisible(true, true);
      const icon = this.playPauseBtn && this.playPauseBtn.querySelector('i');
      if (icon) icon.className = 'fas fa-play';
    }

    onVideoError() {
      if (this.isYoutubeMode || !this.videoPlayer.getAttribute('src')) return;
      this.showLoading(false);
      this.showError('Failed to play this stream. It may be offline or geo-restricted.');
      this.scheduleAutoSkip();
    }

    showLoading(show) {
      if (this.loadingOverlay) this.loadingOverlay.classList.toggle('active', Boolean(show));
    }

    showError(message, kind = 'error') {
      const toast = U.createSafeElement('div', `toast-notice toast-${kind}`);
      const icon = U.createSafeElement('i', kind === 'info' ? 'fas fa-info-circle' : 'fas fa-exclamation-circle');
      const text = U.createSafeElement('span', '', message);
      toast.append(icon, text);
      document.body.appendChild(toast);
      setTimeout(() => toast.remove(), 4500);
    }

    initializeMobileFeatures() {
      const isMobile =
        /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
        (window.matchMedia && window.matchMedia('(max-width: 768px)').matches);
      if (!isMobile) return;
      const controls = document.querySelector('.player-controls-overlay');
      if (!controls) return;
      controls.addEventListener('touchend', (e) => {
        const target = e.target.closest('button');
        if (!target) return;
        this.setControlsOverlayVisible(true, true);
      }, { passive: true });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('video-player')) {
      window.netflixPlayer = new NetflixIPTVPlayer();
    }
  });
})();
