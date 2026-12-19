(function () {
  'use strict';

  const U = window.StreamFlixUtils;

  const CATEGORY_KEYWORDS = {
    all: [],
    news: ['news', 'sport', 'tg', 'calcio', 'tennis'],
    entertainment: ['entertainment', 'movie', 'cine', 'drama', 'general', 'altro', 'discovery', 'mediaset', 'rai', 'sky'],
    music: ['music', 'radio', 'vh1', 'deejay', 'virgin', 'm2o'],
    kids: ['kids', 'family', 'cartoon', 'boing', 'yoyo', 'gulp', 'super']
  };

  class StreamFlixHomepage {
    constructor() {
      this.appMode = this.detectAppMode();
      this.isDesktopApp = this.appMode === 'desktop';
      this.settings = U.loadSettings();
      this.channels = [];
      this.allChannelsSource = [];
      this.allChannelsVisibleCount = 0;
      this.allChannelsChunkSize = 48;
      this.activeCategory = 'all';
      this.searchTerm = '';
      this.channelStatusCache = U.loadStatusCache();
      this.statusProbeQueue = [];
      this.statusProbeInFlight = new Set();
      this.statusProbeWorkers = 0;
      this.maxStatusProbeWorkers = 3;
      this.relayProbeBase = U.resolveRelayEndpoint();
      this.relayHealthEndpoint = U.resolveRelayHealthEndpoint(this.relayProbeBase);
      this.relayEnabled = false;
      this.selectedPlaylist = U.getPreferredPlaylist();

      this.initializeElements();
      this.applyAppMode();
      this.bindEvents();
      this.init();
    }

    async init() {
      await Promise.race([
        this.detectRelaySupport(),
        new Promise((resolve) => setTimeout(resolve, 1800))
      ]);
      await this.loadChannels();
    }

    detectAppMode() {
      const fromDesktopBridge = (window.streamflixDesktop && window.streamflixDesktop.appMode) || '';
      const fromQuery = new URLSearchParams(window.location.search).get('mode') || '';
      const normalized = (fromDesktopBridge || fromQuery || 'web').toLowerCase();
      return normalized === 'desktop' ? 'desktop' : 'web';
    }

    applyAppMode() {
      document.body.dataset.appMode = this.appMode;
      if (!this.isDesktopApp) return;
      document.querySelectorAll('[data-web-only]').forEach((el) => el.remove());
    }

    initializeElements() {
      this.watchNowBtn = document.getElementById('watch-now');
      this.browseChannelsBtn = document.getElementById('browse-channels');
      this.browseChannelsTopBtn = document.getElementById('browse-channels-top');
      this.playCustomUrlBtn = document.getElementById('play-custom-url');
      this.searchInput = document.getElementById('search-input');
      this.allChannelsGrid = document.getElementById('all-channels');
      this.channelTotalBadge = document.getElementById('channel-total-badge');
      this.loadMoreHomeBtn = document.getElementById('load-more-home');
      this.continueWatchingSection = document.getElementById('continue-watching-section');
      this.continueWatchingRow = document.getElementById('continue-watching');
      this.favoritesSection = document.getElementById('favorites-section');
      this.favoritesRow = document.getElementById('favorites-row');
      this.popularChannelsRow = document.getElementById('popular-channels');
      this.categoryCards = document.querySelectorAll('[data-category]');
      this.homePlaylistSelect = document.getElementById('home-playlist-select');
      this.homeMenuToggle = document.getElementById('home-menu-toggle');
      this.homeSidebar = document.getElementById('home-sidebar');
      this.homeSidebarOverlay = document.getElementById('home-sidebar-overlay');
      this.homeSidebarClose = document.getElementById('home-sidebar-close');
      this.playlistQuickBtns = document.querySelectorAll('[data-playlist-switch]');

      if (this.homePlaylistSelect) {
        this.homePlaylistSelect.value = this.selectedPlaylist;
      }
      this.syncPlaylistButtons();
    }

    bindEvents() {
      if (this.watchNowBtn) {
        this.watchNowBtn.addEventListener('click', () => {
          window.location.href = `./player.html?playlist=${encodeURIComponent(this.selectedPlaylist)}`;
        });
      }
      if (this.browseChannelsBtn) {
        this.browseChannelsBtn.addEventListener('click', () => this.scrollToChannels());
      }
      if (this.browseChannelsTopBtn) {
        this.browseChannelsTopBtn.addEventListener('click', () => this.scrollToChannels());
      }
      if (this.playCustomUrlBtn) {
        this.playCustomUrlBtn.addEventListener('click', () => this.promptForCustomUrl());
      }
      if (this.searchInput) {
        let searchTimer = null;
        this.searchInput.addEventListener('input', (e) => {
          clearTimeout(searchTimer);
          const value = e.target.value;
          searchTimer = setTimeout(() => {
            this.searchTerm = value.trim().toLowerCase();
            this.applyFilters();
          }, 120);
        });
      }
      if (this.loadMoreHomeBtn) {
        this.loadMoreHomeBtn.addEventListener('click', () => this.loadMoreAllChannels());
      }
      if (this.homePlaylistSelect) {
        this.homePlaylistSelect.addEventListener('change', (e) => this.switchPlaylist(e.target.value));
      }
      this.playlistQuickBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.dataset.playlistSwitch;
          if (target) this.switchPlaylist(target);
        });
      });

      if (this.homeMenuToggle) {
        this.homeMenuToggle.addEventListener('click', () => this.openHomeSidebar());
      }
      if (this.homeSidebarClose) {
        this.homeSidebarClose.addEventListener('click', () => this.closeHomeSidebar());
      }
      if (this.homeSidebarOverlay) {
        this.homeSidebarOverlay.addEventListener('click', () => this.closeHomeSidebar());
      }
      if (this.homeSidebar) {
        this.homeSidebar.querySelectorAll('a').forEach((link) => {
          link.addEventListener('click', () => this.closeHomeSidebar());
        });
      }

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') this.closeHomeSidebar();
      });

      this.categoryCards.forEach((card) => {
        card.addEventListener('click', () => {
          const category = card.dataset.category || 'all';
          this.activeCategory = category;
          this.categoryCards.forEach((c) => {
            c.classList.toggle('active', c.dataset.category === category);
          });
          this.applyFilters();
          if (card.classList.contains('category-card')) {
            this.scrollToChannels();
          }
        });
      });

      document.querySelectorAll('.row-arrow.prev').forEach((button) => {
        button.addEventListener('click', () => this.scrollRow(button.closest('.row-section'), -1));
      });
      document.querySelectorAll('.row-arrow.next').forEach((button) => {
        button.addEventListener('click', () => this.scrollRow(button.closest('.row-section'), 1));
      });
    }

    syncPlaylistButtons() {
      this.playlistQuickBtns.forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.playlistSwitch === this.selectedPlaylist);
      });
      if (this.homePlaylistSelect) {
        this.homePlaylistSelect.value = this.selectedPlaylist;
      }
    }

    switchPlaylist(nextKey) {
      if (!U.PLAYLISTS[nextKey] || nextKey === this.selectedPlaylist) return;
      this.selectedPlaylist = U.setPreferredPlaylist(nextKey);
      this.searchTerm = '';
      this.activeCategory = 'all';
      if (this.searchInput) this.searchInput.value = '';
      this.categoryCards.forEach((c) => c.classList.toggle('active', c.dataset.category === 'all'));
      this.syncPlaylistButtons();
      this.loadChannels();
    }

    async detectRelaySupport() {
      try {
        const response = await fetch(this.relayHealthEndpoint, { cache: 'no-store' });
        this.relayEnabled = response.ok;
      } catch {
        this.relayEnabled = false;
      }
    }

    async loadChannels(options = {}) {
      const { forceRefresh = false } = options;
      const meta = U.PLAYLISTS[this.selectedPlaylist] || U.PLAYLISTS.global;
      this.renderLoadingGrid();

      try {
        if (!forceRefresh) {
          const cached = U.loadCachedPlaylist(this.selectedPlaylist);
          if (cached && cached.length > 0) {
            this.channels = cached;
            this.renderAllSections();
            return;
          }
        }

        const response = await fetch(meta.url, { cache: forceRefresh ? 'no-cache' : 'default' });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const text = await response.text();
        this.channels = U.parseM3U(text, this.selectedPlaylist);
        U.saveCachedPlaylist(this.selectedPlaylist, this.channels);
        this.renderAllSections();
      } catch (error) {
        this.showToast(`Failed to load ${meta.label} playlist (${error.message})`);
        this.channels = [];
        this.renderAllSections();
      }
    }

    renderLoadingGrid() {
      if (!this.allChannelsGrid) return;
      this.allChannelsGrid.innerHTML = '';
      for (let i = 0; i < 8; i += 1) {
        this.allChannelsGrid.appendChild(U.createSafeElement('div', 'placeholder-card'));
      }
    }

    renderAllSections() {
      this.renderFavoritesRow();
      this.renderContinueWatching();
      this.renderPopularChannels();
      this.applyFilters();
    }

    renderFavoritesRow() {
      if (!this.favoritesRow || !this.favoritesSection) return;
      const favorites = U.getFavorites();
      this.favoritesSection.style.display = favorites.length > 0 ? '' : 'none';
      this.favoritesRow.innerHTML = '';
      const frag = document.createDocumentFragment();
      favorites.forEach((ch) => frag.appendChild(this.createChannelCard(ch, 'horizontal')));
      this.favoritesRow.appendChild(frag);
    }

    renderContinueWatching() {
      if (!this.continueWatchingRow || !this.continueWatchingSection) return;
      const recent = U.getRecentChannels();
      const items = recent.length > 0 ? recent : this.channels.slice(0, 6);
      this.continueWatchingSection.style.display = items.length > 0 ? '' : 'none';
      this.continueWatchingRow.innerHTML = '';
      const frag = document.createDocumentFragment();
      items.forEach((ch) => frag.appendChild(this.createChannelCard(ch, 'horizontal')));
      this.continueWatchingRow.appendChild(frag);
    }

    renderPopularChannels() {
      if (!this.popularChannelsRow) return;
      const popular = this.shuffleArray(this.channels).slice(0, 14);
      this.popularChannelsRow.innerHTML = '';
      const frag = document.createDocumentFragment();
      popular.forEach((ch) => frag.appendChild(this.createChannelCard(ch, 'horizontal')));
      this.popularChannelsRow.appendChild(frag);
      this.queueStatusChecks(popular);
    }

    applyFilters() {
      const keywords = CATEGORY_KEYWORDS[this.activeCategory] || [];
      const term = this.searchTerm;

      const filtered = this.channels.filter((ch) => {
        const groupLower = (ch.group || '').toLowerCase();
        const nameLower = (ch.name || '').toLowerCase();
        const matchesCat =
          this.activeCategory === 'all' ||
          keywords.some((kw) => groupLower.includes(kw) || nameLower.includes(kw));
        const matchesSearch = !term || nameLower.includes(term) || groupLower.includes(term);
        return matchesCat && matchesSearch;
      });

      this.allChannelsSource = filtered;
      this.allChannelsVisibleCount = Math.min(this.allChannelsChunkSize, filtered.length);
      if (this.channelTotalBadge) {
        this.channelTotalBadge.textContent = `${filtered.length} channels`;
      }
      this.renderAllChannelsPage();
    }

    renderAllChannelsPage() {
      if (!this.allChannelsGrid) return;
      this.allChannelsGrid.innerHTML = '';

      if (this.allChannelsSource.length === 0) {
        const empty = U.createSafeElement('div', 'no-channels-message');
        const icon = U.createSafeElement('i', 'fas fa-satellite-dish');
        const msg = U.createSafeElement('p', '', 'No channels match your filter.');
        empty.append(icon, msg);
        this.allChannelsGrid.appendChild(empty);
        this.updateLoadMoreButton();
        return;
      }

      const visible = this.allChannelsSource.slice(0, this.allChannelsVisibleCount);
      const frag = document.createDocumentFragment();
      visible.forEach((ch) => frag.appendChild(this.createChannelCard(ch, 'vertical')));
      this.allChannelsGrid.appendChild(frag);
      this.updateLoadMoreButton();
      this.queueStatusChecks(visible.slice(0, 24));
    }

    loadMoreAllChannels() {
      if (this.allChannelsVisibleCount >= this.allChannelsSource.length) return;
      this.allChannelsVisibleCount = Math.min(
        this.allChannelsVisibleCount + this.allChannelsChunkSize,
        this.allChannelsSource.length
      );
      this.renderAllChannelsPage();
    }

    updateLoadMoreButton() {
      if (!this.loadMoreHomeBtn) return;
      const remaining = this.allChannelsSource.length - this.allChannelsVisibleCount;
      if (remaining > 0) {
        this.loadMoreHomeBtn.style.display = 'inline-flex';
        this.loadMoreHomeBtn.textContent = `Load More (${remaining} left)`;
      } else {
        this.loadMoreHomeBtn.style.display = 'none';
      }
    }

    createChannelCard(channel, style) {
      const card = document.createElement('article');
      card.className = style === 'horizontal' ? 'channel-card-horizontal' : 'channel-card';
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `Play ${channel.name || 'channel'}`);

      const thumb = U.createSafeElement('div', 'channel-thumbnail');
      const placeholder = U.createSafeElement('div', 'channel-placeholder');
      placeholder.style.background = U.getGroupColor(channel.group);
      placeholder.textContent = (channel.name || 'TV').slice(0, 2).toUpperCase();
      thumb.appendChild(placeholder);

      const safeLogo = U.sanitizeHttpUrl(channel.logo);
      if (safeLogo) {
        const img = document.createElement('img');
        img.className = 'channel-thumb-img';
        img.src = safeLogo;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => {
          img.remove();
        });
        thumb.appendChild(img);
      }

      if (this.settings.probeStatus) {
        const status = this.getChannelStatus(channel.url);
        const badge = U.createSafeElement('span', `channel-live-badge status-${status}`);
        badge.dataset.channelKey = U.hashString(channel.url || '');
        badge.textContent = status === 'live' ? 'LIVE' : status === 'dead' ? 'OFF' : '...';
        thumb.appendChild(badge);
      }

      const favBtn = U.createSafeElement('button', 'card-fav-btn');
      favBtn.type = 'button';
      const favored = U.isFavorite(channel.url);
      favBtn.classList.toggle('active', favored);
      favBtn.setAttribute('aria-label', favored ? 'Remove from favorites' : 'Add to favorites');
      const favIcon = U.createSafeElement('i', favored ? 'fas fa-heart' : 'far fa-heart');
      favBtn.appendChild(favIcon);
      favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const added = U.toggleFavorite({ ...channel, playlist: channel.playlist || this.selectedPlaylist });
        favBtn.classList.toggle('active', added);
        favIcon.className = added ? 'fas fa-heart' : 'far fa-heart';
        this.renderFavoritesRow();
      });
      thumb.appendChild(favBtn);

      const playOverlay = U.createSafeElement('div', 'channel-overlay');
      const playIcon = U.createSafeElement('span', 'play-pill');
      playIcon.appendChild(U.createSafeElement('i', 'fas fa-play'));
      playOverlay.appendChild(playIcon);
      thumb.appendChild(playOverlay);

      const info = U.createSafeElement('div', 'channel-info');
      const title = U.createSafeElement('h3', 'channel-name', channel.name || 'Unknown Channel');
      const group = U.createSafeElement('p', 'channel-group', channel.group || 'General');
      info.append(title, group);

      card.append(thumb, info);

      const openChannel = () => this.playChannel(channel);
      card.addEventListener('click', openChannel);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openChannel();
        }
      });

      return card;
    }

    playChannel(channel) {
      if (!channel || !channel.url) return;
      const playlistKey = channel.playlist || this.selectedPlaylist;
      U.addRecentChannel({ ...channel, playlist: playlistKey });
      const query = new URLSearchParams({
        channel: channel.id || U.hashString(channel.url),
        stream: channel.url,
        name: channel.name || '',
        group: channel.group || '',
        logo: channel.logo || '',
        playlist: playlistKey
      });
      window.location.href = `./player.html?${query.toString()}`;
    }

    promptForCustomUrl() {
      const raw = prompt('Enter a stream URL (YouTube, .m3u8, .mp4, etc.):');
      if (!raw) return;
      const cleanUrl = U.sanitizeHttpUrl(raw);
      if (!cleanUrl) {
        this.showToast('Please enter a valid http:// or https:// URL.');
        return;
      }
      const query = new URLSearchParams({
        stream: cleanUrl,
        name: 'Custom Stream',
        group: 'User Input',
        playlist: this.selectedPlaylist
      });
      window.location.href = `./player.html?${query.toString()}`;
    }

    scrollToChannels() {
      const section = document.querySelector('.all-channels-section');
      if (section) section.scrollIntoView({ behavior: 'smooth' });
    }

    scrollRow(row, direction) {
      if (!row) return;
      const content = row.querySelector('.row-content');
      if (content) {
        content.scrollBy({ left: direction * 360, behavior: 'smooth' });
      }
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
        const fresh = entry && Date.now() - entry.checkedAt <= U.STATUS_TTL_MS;
        if (fresh || this.statusProbeInFlight.has(ch.url)) return;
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

    buildProbeUrl(url) {
      if (!url) return null;
      const isMixed = window.location.protocol === 'https:' && /^http:\/\//i.test(url);
      if (this.relayEnabled && (this.settings.relayMode === 'always' || isMixed)) {
        return U.buildRelayUrl(url, this.relayProbeBase);
      }
      if (isMixed) return null;
      return url;
    }

    async probeChannelStatus(url) {
      const target = this.buildProbeUrl(url);
      if (!target) {
        this.setChannelStatus(url, 'dead');
        return;
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      try {
        // Lightweight HEAD probe first; avoid downloading full video segments.
        let res = await fetch(target, { method: 'HEAD', cache: 'no-store', signal: controller.signal });
        if (res.status === 405 || res.status === 501) {
          res = await fetch(target, {
            method: 'GET',
            headers: { Range: 'bytes=0-0' },
            cache: 'no-store',
            signal: controller.signal
          });
        }
        if (res.ok || res.status === 206) {
          this.setChannelStatus(url, 'live');
          return;
        }
        // Fallback through relay when direct cross-origin probe fails (e.g. non-404 block)
        if (this.relayEnabled && target === url && this.settings.relayMode !== 'off') {
          const relayRes = await fetch(U.buildRelayUrl(url, this.relayProbeBase), {
            method: 'HEAD',
            cache: 'no-store',
            signal: controller.signal
          });
          this.setChannelStatus(url, relayRes.ok ? 'live' : 'dead');
          return;
        }
        this.setChannelStatus(url, 'dead');
      } catch {
        // CORS block on direct HEAD — try relay HEAD if available
        if (this.relayEnabled && target === url && this.settings.relayMode !== 'off') {
          try {
            const relayRes = await fetch(U.buildRelayUrl(url, this.relayProbeBase), {
              method: 'HEAD',
              cache: 'no-store'
            });
            this.setChannelStatus(url, relayRes.ok ? 'live' : 'dead');
            return;
          } catch {
            // Fall through
          }
        }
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

    showToast(message) {
      const div = U.createSafeElement('div', 'error-message', message);
      document.body.appendChild(div);
      setTimeout(() => div.remove(), 4500);
    }

    shuffleArray(list) {
      const copy = [...list];
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    }

    openHomeSidebar() {
      if (!this.homeSidebar || !this.homeSidebarOverlay) return;
      this.homeSidebar.classList.add('open');
      this.homeSidebarOverlay.classList.add('visible');
      document.body.classList.add('home-sidebar-open');
    }

    closeHomeSidebar() {
      if (!this.homeSidebar || !this.homeSidebarOverlay) return;
      this.homeSidebar.classList.remove('open');
      this.homeSidebarOverlay.classList.remove('visible');
      document.body.classList.remove('home-sidebar-open');
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    window.homepage = new StreamFlixHomepage();
  });
})();
