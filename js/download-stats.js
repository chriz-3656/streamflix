(function () {
  'use strict';

  const API_URL = 'https://api.github.com/repos/chriz-3656/streamflix/releases?per_page=30';
  const CACHE_KEY = 'streamflix-dl-stats-v1';
  const CACHE_TTL_MS = 5 * 60 * 1000;

  function formatCount(n) {
    const num = Number(n) || 0;
    if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
    return String(num);
  }

  function loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || Date.now() - parsed.savedAt > CACHE_TTL_MS) return null;
      return parsed.stats;
    } catch {
      return null;
    }
  }

  function saveCache(stats) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt: Date.now(), stats }));
    } catch {
      // Ignore storage errors.
    }
  }

  function applyStats(stats) {
    if (!stats) return;
    const { total, byAsset } = stats;

    document.querySelectorAll('#total-downloads-count').forEach((el) => {
      el.textContent = formatCount(total);
    });

    document.querySelectorAll('[data-dl-asset]').forEach((el) => {
      const name = el.getAttribute('data-dl-asset');
      if (!name) return;
      const count = byAsset[name] || 0;
      el.textContent = `${formatCount(count)} downloads`;
    });

    document.querySelectorAll('[data-dl-group]').forEach((el) => {
      const names = (el.getAttribute('data-dl-group') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const sum = names.reduce((acc, n) => acc + (byAsset[n] || 0), 0);
      el.textContent = `${formatCount(sum)} total`;
    });
  }

  async function fetchStats() {
    const cached = loadCache();
    if (cached) {
      applyStats(cached);
      return;
    }

    try {
      const res = await fetch(API_URL, {
        headers: { Accept: 'application/vnd.github+json' }
      });
      if (!res.ok) return;
      const releases = await res.json();
      if (!Array.isArray(releases)) return;

      let total = 0;
      const byAsset = {};
      releases.forEach((rel) => {
        if (!rel || !Array.isArray(rel.assets)) return;
        rel.assets.forEach((asset) => {
          if (!asset || !asset.name) return;
          const cnt = Number(asset.download_count) || 0;
          byAsset[asset.name] = (byAsset[asset.name] || 0) + cnt;
          total += cnt;
        });
      });

      const stats = { total, byAsset };
      saveCache(stats);
      applyStats(stats);
    } catch {
      // Fail quietly if offline or rate-limited.
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    fetchStats();

    // Optimistically bump displayed count on download click.
    document.querySelectorAll('a[data-dl-track]').forEach((link) => {
      link.addEventListener('click', () => {
        const name = link.getAttribute('data-dl-track');
        const cached = loadCache();
        if (!cached || !name) return;
        cached.byAsset[name] = (cached.byAsset[name] || 0) + 1;
        cached.total = (cached.total || 0) + 1;
        saveCache(cached);
        applyStats(cached);
      });
    });
  });
})();
