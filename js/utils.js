(function (global) {
  'use strict';

  const STORAGE_KEYS = {
    preferredPlaylist: 'streamflix-preferred-playlist',
    continueWatching: 'continue-watching',
    favorites: 'streamflix-favorites-v1',
    statusCache: 'streamflix-channel-status-v1',
    settings: 'streamflix-settings-v2',
    playlistPrefix: 'streamflix-channels-v2-'
  };

  const DEFAULT_SETTINGS = {
    autoSkip: false,
    probeStatus: false,
    relayMode: 'auto' // 'auto' | 'always' | 'off'
  };

  const PLAYLISTS = {
    global: {
      label: 'Global',
      url: 'https://iptv-org.github.io/iptv/index.m3u',
      badge: '10k+ channels',
      allowAnyHttp: false
    },
    india: {
      label: 'India',
      url: 'https://iptv-org.github.io/iptv/countries/in.m3u',
      badge: 'Regional',
      allowAnyHttp: false
    },
    italy: {
      label: 'Italy',
      url: 'https://iptv-org.github.io/iptv/countries/it.m3u',
      badge: 'Live',
      allowAnyHttp: false
    },
    italy_curated: {
      label: 'Italy (Curated)',
      url: './playlists/iptvitaly.m3u',
      badge: 'Uploaded',
      allowAnyHttp: true
    }
  };

  const PLAYLIST_TTL_MS = 30 * 60 * 1000;
  const STATUS_TTL_MS = 10 * 60 * 1000;
  const MAX_STATUS_CACHE_ENTRIES = 600;
  const DEFAULT_CLOUDFLARE_RELAY = 'https://streamflix-relay.chrizmonsaji.workers.dev';

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeHttpUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    try {
      const parsed = new URL(rawUrl.trim(), window.location.href);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
      return '';
    } catch {
      return '';
    }
  }

  function hashString(input) {
    let h = 2166136261 >>> 0;
    const str = String(input || '');
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'ch_' + (h >>> 0).toString(36);
  }

  function safeGetJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch {
      return fallback;
    }
  }

  function safeSetJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function loadSettings() {
    const stored = safeGetJson(STORAGE_KEYS.settings, {});
    return {
      autoSkip: Boolean(stored.autoSkip),
      probeStatus: stored.probeStatus !== undefined ? Boolean(stored.probeStatus) : DEFAULT_SETTINGS.probeStatus,
      relayMode: ['auto', 'always', 'off'].includes(stored.relayMode) ? stored.relayMode : DEFAULT_SETTINGS.relayMode
    };
  }

  function saveSettings(next) {
    const merged = { ...loadSettings(), ...next };
    safeSetJson(STORAGE_KEYS.settings, merged);
    return merged;
  }

  function getPreferredPlaylist() {
    const stored = localStorage.getItem(STORAGE_KEYS.preferredPlaylist);
    return stored && PLAYLISTS[stored] ? stored : 'global';
  }

  function setPreferredPlaylist(key) {
    if (!PLAYLISTS[key]) return 'global';
    try {
      localStorage.setItem(STORAGE_KEYS.preferredPlaylist, key);
    } catch {
      // Ignore storage errors.
    }
    return key;
  }

  function loadCachedPlaylist(key) {
    const entry = safeGetJson(STORAGE_KEYS.playlistPrefix + key, null);
    if (!entry || !Array.isArray(entry.channels)) return null;
    if (!entry.savedAt || Date.now() - entry.savedAt > PLAYLIST_TTL_MS) return null;
    return entry.channels;
  }

  function saveCachedPlaylist(key, channels) {
    // Skip caching huge playlists if storage quota is tight.
    if (!Array.isArray(channels) || channels.length > 4000) return false;
    return safeSetJson(STORAGE_KEYS.playlistPrefix + key, {
      savedAt: Date.now(),
      channels
    });
  }

  function clearAllCaches() {
    try {
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && (k.startsWith(STORAGE_KEYS.playlistPrefix) || k.startsWith('streamflix-channels-') || k === STORAGE_KEYS.statusCache)) {
          toRemove.push(k);
        }
      }
      toRemove.forEach((k) => localStorage.removeItem(k));
    } catch {
      // Ignore storage errors.
    }
  }

  function loadStatusCache() {
    const raw = safeGetJson(STORAGE_KEYS.statusCache, {});
    return raw && typeof raw === 'object' ? pruneStatusCache(raw) : {};
  }

  function pruneStatusCache(cache) {
    const now = Date.now();
    const entries = Object.entries(cache || {}).filter(
      ([, entry]) => entry && typeof entry.checkedAt === 'number' && now - entry.checkedAt <= STATUS_TTL_MS
    );
    if (entries.length > MAX_STATUS_CACHE_ENTRIES) {
      entries.sort((a, b) => b[1].checkedAt - a[1].checkedAt);
      entries.length = MAX_STATUS_CACHE_ENTRIES;
    }
    return Object.fromEntries(entries);
  }

  function getFavorites() {
    const list = safeGetJson(STORAGE_KEYS.favorites, []);
    return Array.isArray(list) ? list : [];
  }

  function isFavorite(url) {
    if (!url) return false;
    return getFavorites().some((item) => item && item.url === url);
  }

  function toggleFavorite(channel) {
    if (!channel || !channel.url) return false;
    const list = getFavorites();
    const idx = list.findIndex((item) => item && item.url === channel.url);
    let added = false;
    if (idx >= 0) {
      list.splice(idx, 1);
    } else {
      list.unshift({
        id: channel.id || hashString(channel.url),
        name: channel.name || 'Channel',
        group: channel.group || 'General',
        logo: channel.logo || '',
        resolution: channel.resolution || 'SD',
        url: channel.url,
        playlist: channel.playlist || getPreferredPlaylist()
      });
      if (list.length > 100) list.length = 100;
      added = true;
    }
    safeSetJson(STORAGE_KEYS.favorites, list);
    return added;
  }

  function getRecentChannels() {
    const list = safeGetJson(STORAGE_KEYS.continueWatching, []);
    return Array.isArray(list) ? list : [];
  }

  function addRecentChannel(channel) {
    if (!channel || !channel.url) return;
    let list = getRecentChannels().filter((c) => c && c.url && c.url !== channel.url);
    list.unshift({
      id: channel.id || hashString(channel.url),
      name: channel.name || 'Channel',
      group: channel.group || 'General',
      logo: channel.logo || '',
      resolution: channel.resolution || 'SD',
      url: channel.url,
      playlist: channel.playlist || getPreferredPlaylist()
    });
    if (list.length > 12) list = list.slice(0, 12);
    safeSetJson(STORAGE_KEYS.continueWatching, list);
  }

  function isYoutubeUrl(url) {
    if (!url) return false;
    return /(^https?:\/\/)?(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(url);
  }

  function isValidStreamUrl(url, allowAnyHttp) {
    const clean = sanitizeHttpUrl(url);
    if (!clean) return false;
    if (allowAnyHttp) return true;
    const lower = clean.toLowerCase();
    return (
      lower.includes('.m3u8') ||
      lower.includes('.mp4') ||
      lower.includes('.ts') ||
      lower.includes('.webm') ||
      lower.includes('live') ||
      lower.includes('stream') ||
      lower.includes('relinker') ||
      lower.includes('jmp2.uk/') ||
      isYoutubeUrl(clean)
    );
  }

  function findExtinfComma(line) {
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"' && line[i - 1] !== '\\') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        return i;
      }
    }
    return line.lastIndexOf(',');
  }

  function getAttribute(text, attrName) {
    const match = text.match(new RegExp(attrName + '="([^"]*)"', 'i'));
    return match ? match[1].trim() : '';
  }

  function extractResolution(name) {
    const match = String(name || '').match(/\((\d+p)\)$/i);
    return match ? match[1].toLowerCase() : 'LIVE';
  }

  function parseM3U(playlistText, playlistKey) {
    const meta = PLAYLISTS[playlistKey] || PLAYLISTS.global;
    const lines = String(playlistText || '').split(/\r?\n/);
    const channels = [];
    const seenUrls = new Set();
    let currentChannel = null;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;

      if (line.startsWith('#EXTINF:')) {
        const commaIdx = findExtinfComma(line);
        const attrs = commaIdx >= 0 ? line.slice(0, commaIdx) : line;
        const rawName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : 'Unknown Channel';
        const cleanName = rawName.replace(/\s*\(\d+p\)$/i, '').trim() || rawName;
        const group = getAttribute(attrs, 'group-title') || 'General';
        const logo = sanitizeHttpUrl(getAttribute(attrs, 'tvg-logo'));
        const tvgId = getAttribute(attrs, 'tvg-id');
        const chno = getAttribute(attrs, 'tvg-chno');

        currentChannel = {
          name: cleanName,
          originalName: rawName,
          group,
          logo,
          tvgId,
          chno,
          resolution: extractResolution(rawName),
          userAgent: '',
          url: '',
          id: '',
          playlist: playlistKey
        };
      } else if (line.startsWith('#EXTVLCOPT:') && currentChannel) {
        const uaMatch = line.match(/http-user-agent=(.+)$/i);
        if (uaMatch) {
          currentChannel.userAgent = uaMatch[1].trim();
        }
      } else if (!line.startsWith('#') && currentChannel) {
        const cleanUrl = sanitizeHttpUrl(line);
        if (cleanUrl && !seenUrls.has(cleanUrl) && isValidStreamUrl(cleanUrl, meta.allowAnyHttp)) {
          currentChannel.url = cleanUrl;
          currentChannel.id = hashString(cleanUrl);
          seenUrls.add(cleanUrl);
          channels.push(currentChannel);
        }
        currentChannel = null;
      }
    }

    return channels;
  }

  function resolveRelayEndpoint() {
    const fromWindow = typeof global.STREAMFLIX_RELAY_BASE === 'string' ? global.STREAMFLIX_RELAY_BASE.trim() : '';
    let fromMeta = '';
    try {
      const meta = document.querySelector('meta[name="streamflix-relay-base"]');
      fromMeta = meta ? (meta.content || '').trim() : '';
    } catch {
      fromMeta = '';
    }
    const isPages = /pages\.dev$/i.test(window.location.hostname || '');
    const raw = fromWindow || fromMeta || (isPages ? DEFAULT_CLOUDFLARE_RELAY : '/api/relay');
    return raw.replace(/\/+$/, '');
  }

  function resolveRelayHealthEndpoint(endpoint) {
    const base = endpoint || resolveRelayEndpoint();
    return `${base}/health`;
  }

  function resolveRelayProbeEndpoint(endpoint) {
    const base = (endpoint || resolveRelayEndpoint()).replace(/\/+$/, '');
    return `${base}/probe`;
  }

  function buildRelayUrl(url, endpoint) {
    const base = (endpoint || resolveRelayEndpoint()).replace(/\/+$/, '');
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}url=${encodeURIComponent(url)}`;
  }

  function getGroupColor(group) {
    const g = String(group || '').toLowerCase();
    if (g.includes('news') || g.includes('tg')) return '#b91c1c';
    if (g.includes('sport')) return '#0369a1';
    if (g.includes('movie') || g.includes('cine')) return '#b45309';
    if (g.includes('music') || g.includes('radio')) return '#7e22ce';
    if (g.includes('kid') || g.includes('family') || g.includes('cartoon')) return '#15803d';
    if (g.includes('rai')) return '#1d4ed8';
    if (g.includes('mediaset')) return '#0f766e';
    if (g.includes('sky')) return '#4338ca';
    if (g.includes('discovery')) return '#c2410c';
    if (g.includes('entertain')) return '#be123c';
    return '#3f3f46';
  }

  function createSafeElement(tag, className, textContent) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (textContent !== undefined) el.textContent = textContent;
    return el;
  }

  global.StreamFlixUtils = {
    STORAGE_KEYS,
    DEFAULT_SETTINGS,
    PLAYLISTS,
    STATUS_TTL_MS,
    escapeHtml,
    sanitizeHttpUrl,
    hashString,
    safeGetJson,
    safeSetJson,
    loadSettings,
    saveSettings,
    getPreferredPlaylist,
    setPreferredPlaylist,
    loadCachedPlaylist,
    saveCachedPlaylist,
    clearAllCaches,
    loadStatusCache,
    pruneStatusCache,
    getFavorites,
    isFavorite,
    toggleFavorite,
    getRecentChannels,
    addRecentChannel,
    isYoutubeUrl,
    isValidStreamUrl,
    parseM3U,
    resolveRelayEndpoint,
    resolveRelayHealthEndpoint,
    resolveRelayProbeEndpoint,
    buildRelayUrl,
    getGroupColor,
    createSafeElement
  };
})(window);
