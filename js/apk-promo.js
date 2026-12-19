(function () {
  'use strict';

  const APK_URL = 'https://github.com/chriz-3656/streamflix/releases/download/v2.7.0/StreamFlix-v2.7.0.apk';
  const DISMISS_KEY = 'streamflix-apk-promo-dismissed-at';
  const DISMISS_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000;

  function isDesktopMode() {
    const bridge = window.streamflixDesktop && window.streamflixDesktop.appMode;
    const query = new URLSearchParams(window.location.search).get('mode');
    return (bridge || query || '').toLowerCase() === 'desktop';
  }

  function isAndroid() {
    return /Android/i.test(navigator.userAgent || '');
  }

  function isDismissed() {
    try {
      const ts = Number(localStorage.getItem(DISMISS_KEY) || '0');
      return ts > 0 && Date.now() - ts < DISMISS_COOLDOWN_MS;
    } catch {
      return false;
    }
  }

  function dismiss() {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      // Ignore storage errors.
    }
  }

  function makeEl(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function buildPromoContent(onDismiss) {
    const wrap = makeEl('div', 'apk-promo-inner');

    const iconWrap = makeEl('div', 'apk-promo-icon');
    iconWrap.appendChild(makeEl('i', 'fab fa-android'));

    const textWrap = makeEl('div', 'apk-promo-text');
    const heading = makeEl(
      'strong',
      '',
      isAndroid()
        ? 'Better Playback on Android App (v2.7.0)'
        : 'Get the StreamFlix Android APK (v2.7.0)'
    );
    const sub = makeEl(
      'span',
      '',
      'Native Media3 player, no CORS blocks, 14 regions, 11 languages & draggable PiP.'
    );
    textWrap.append(heading, sub);

    const actions = makeEl('div', 'apk-promo-actions');
    const dlLink = makeEl('a', 'apk-btn-primary', 'Download APK');
    dlLink.href = APK_URL;
    dlLink.setAttribute('data-dl-track', 'StreamFlix-v2.7.0.apk');
    dlLink.target = '_blank';
    dlLink.rel = 'noopener noreferrer';

    const moreLink = makeEl('a', 'apk-btn-secondary', 'All Apps');
    moreLink.href = './download.html';

    const closeBtn = makeEl('button', 'apk-promo-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Dismiss Android app notice');
    closeBtn.appendChild(makeEl('i', 'fas fa-times'));
    closeBtn.addEventListener('click', onDismiss);

    actions.append(dlLink, moreLink, closeBtn);
    wrap.append(iconWrap, textWrap, actions);
    return wrap;
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (isDesktopMode() || isDismissed()) return;

    const inlineSlot = document.getElementById('apk-promo-slot');
    if (inlineSlot) {
      const banner = makeEl('div', 'apk-promo-banner');
      banner.appendChild(
        buildPromoContent(() => {
          dismiss();
          banner.remove();
        })
      );
      inlineSlot.appendChild(banner);
      return;
    }

    // Player page: show subtle floating corner notice after a brief moment
    const isPlayerPage = document.body.classList.contains('video-player-page');
    if (isPlayerPage) {
      const toast = makeEl('aside', 'apk-promo-float');
      toast.setAttribute('role', 'region');
      toast.setAttribute('aria-label', 'StreamFlix Android app recommendation');
      toast.appendChild(
        buildPromoContent(() => {
          dismiss();
          toast.classList.remove('open');
        })
      );
      document.body.appendChild(toast);
      setTimeout(() => {
        if (!document.fullscreenElement) {
          toast.classList.add('open');
        }
      }, 2200);
    }
  });
})();
