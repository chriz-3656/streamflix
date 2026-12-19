(function () {
  'use strict';

  const U = window.StreamFlixUtils;
  const CURRENT_VERSION = '2.8.0';
  const STORAGE_KEY = 'streamflix-whats-new-seen';

  const CHANGELOG_ENTRIES = [
    {
      version: '2.8.0',
      date: '2026-12-19',
      tag: 'Latest',
      items: [
        'Android auto-update detection on startup + manual Update Checker in Settings.',
        'In-app APK downloader with live progress bar and Android 8+ install-permission flow.',
        'Conflict-free upgrades (same package ID & signing key, bumped versionCode = 4).',
        'Automatic cleanup of temporary update APK after installing the new version.',
        'Automatic post-update "What\'s New" changelog dialog inside the Android app.'
      ]
    },
    {
      version: '2.7.0',
      date: '2026-12-19',
      tag: 'Previous',
      items: [
        'Launched native Android APK (Kotlin + Media3) — smooth playback, no WebView, no CORS limits.',
        'Website Obsidian + Red theme, real StreamFlix logo & animated splash screen on Android.',
        '14 Region playlists + 11 Language filters, Settings with Cache Management & Creator links.',
        'Movable draggable floating mini-player + auto-PiP on Android 8.0+.',
        'Live GitHub release download counts & combined Linux (.deb + AppImage) download card.',
        'Upcoming roadmap: standalone native Windows & Linux apps (replacing Electron wrapper).'
      ]
    },
    {
      version: '2.6.0',
      date: '2026-12-19',
      tag: 'Previous',
      items: [
        'Italy (Live) switched to IPTV-org (376 channels, ~76% live HLS); uploaded list preserved as Italy (Curated).',
        'Redesigned fast, lightweight dark UI — instant load, no blocking splash screen.',
        'Wired Favorites, Recent, and Player Settings modal (auto-skip, relay mode, cache clear).',
        'Fixed EXTINF quoted-comma parsing and jmp2.uk redirects for Global & India.',
        'Eliminated background CORS/403/526 console errors with opt-in /probe support.',
        'Hardened SSRF, redirect, XSS, Electron, and static-serving security.'
      ]
    },
    {
      version: '2.3.0',
      date: '2026-02-19',
      tag: 'Previous',
      items: [
        'Electron desktop builds for Windows (.exe) and Linux (.deb) with local relay.',
        'Cloudflare Worker relay template, PWA manifest, and service worker.'
      ]
    }
  ];

  function createEl(tag, cls, text) {
    if (U && U.createSafeElement) return U.createSafeElement(tag, cls, text);
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function hasSeenCurrent() {
    try {
      return localStorage.getItem(STORAGE_KEY) === CURRENT_VERSION;
    } catch {
      return false;
    }
  }

  function markSeen() {
    try {
      localStorage.setItem(STORAGE_KEY, CURRENT_VERSION);
    } catch {
      // Ignore storage errors.
    }
  }

  function updateBellDot() {
    const dot = document.getElementById('whats-new-dot');
    if (dot) dot.style.display = hasSeenCurrent() ? 'none' : 'block';
  }

  function initChangelogPopup() {
    const toast = createEl('aside', 'whats-new-toast');
    toast.id = 'whats-new-toast';
    toast.setAttribute('role', 'region');
    toast.setAttribute('aria-label', "What's new in StreamFlix");

    const latest = CHANGELOG_ENTRIES[0];

    const header = createEl('div', 'wn-header');
    const titleWrap = createEl('div', 'wn-title-wrap');
    titleWrap.append(
      createEl('span', 'wn-badge', `NEW • v${latest.version}`),
      createEl('strong', 'wn-title', "What's New")
    );
    const closeBtn = createEl('button', 'wn-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.appendChild(createEl('i', 'fas fa-times'));
    header.append(titleWrap, closeBtn);

    const list = createEl('ul', 'wn-list');
    latest.items.slice(0, 4).forEach((item) => {
      list.appendChild(createEl('li', '', item));
    });

    const actions = createEl('div', 'wn-actions');
    const viewBtn = createEl('button', 'wn-btn-secondary', 'Full Changelog');
    viewBtn.type = 'button';
    const gotItBtn = createEl('button', 'wn-btn-primary', 'Got it');
    gotItBtn.type = 'button';
    actions.append(viewBtn, gotItBtn);

    toast.append(header, list, actions);
    document.body.appendChild(toast);

    // Full Changelog Modal
    const modal = createEl('div', 'modal-backdrop');
    modal.id = 'changelog-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'changelog-modal-title');

    const card = createEl('div', 'modal-card changelog-card');
    const mHeader = createEl('div', 'modal-header');
    const mTitle = createEl('h3', '', 'Release Changelog');
    mTitle.id = 'changelog-modal-title';
    const mClose = createEl('button', 'close-btn');
    mClose.type = 'button';
    mClose.setAttribute('aria-label', 'Close changelog');
    mClose.appendChild(createEl('i', 'fas fa-times'));
    mHeader.append(mTitle, mClose);

    const mBody = createEl('div', 'changelog-body');
    CHANGELOG_ENTRIES.forEach((entry) => {
      const section = createEl('div', 'cl-release');
      const rHead = createEl('div', 'cl-release-head');
      rHead.append(
        createEl('span', 'wn-badge', `v${entry.version}`),
        createEl('span', 'cl-date', entry.date)
      );
      const rList = createEl('ul', 'wn-list');
      entry.items.forEach((text) => rList.appendChild(createEl('li', '', text)));
      section.append(rHead, rList);
      mBody.appendChild(section);
    });

    const mFooter = createEl('div', 'wn-actions');
    const ghLink = createEl('a', 'wn-btn-secondary', 'GitHub Releases');
    ghLink.href = `https://github.com/chriz-3656/streamflix/releases/tag/v${CURRENT_VERSION}`;
    ghLink.target = '_blank';
    ghLink.rel = 'noopener noreferrer';
    const doneBtn = createEl('button', 'wn-btn-primary', 'Close');
    doneBtn.type = 'button';
    mFooter.append(ghLink, doneBtn);

    card.append(mHeader, mBody, mFooter);
    modal.appendChild(card);
    document.body.appendChild(modal);

    const dismissToast = () => {
      toast.classList.remove('open');
      markSeen();
      updateBellDot();
    };

    const openModal = () => {
      toast.classList.remove('open');
      modal.classList.add('open');
      markSeen();
      updateBellDot();
    };

    const closeModal = () => modal.classList.remove('open');

    closeBtn.addEventListener('click', dismissToast);
    gotItBtn.addEventListener('click', dismissToast);
    viewBtn.addEventListener('click', openModal);
    mClose.addEventListener('click', closeModal);
    doneBtn.addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal.classList.contains('open')) {
        closeModal();
      }
    });

    const bellBtn = document.getElementById('whats-new-btn');
    if (bellBtn) {
      bellBtn.addEventListener('click', openModal);
    }

    const sidebarChangelogLink = document.getElementById('sidebar-changelog-link');
    if (sidebarChangelogLink) {
      sidebarChangelogLink.addEventListener('click', (e) => {
        e.preventDefault();
        openModal();
      });
    }

    updateBellDot();

    if (!hasSeenCurrent()) {
      setTimeout(() => {
        toast.classList.add('open');
      }, 900);
    }
  }

  document.addEventListener('DOMContentLoaded', initChangelogPopup);
})();
