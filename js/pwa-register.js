(function registerStreamFlixServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((error) => {
        console.warn('Service worker registration failed:', error);
      });
    });
  }

  let deferredPrompt = null;
  const installBtn = document.getElementById('pwa-install-btn');

  if (installBtn) {
    installBtn.addEventListener('click', async (event) => {
      event.preventDefault();
      if (!deferredPrompt) return;
      installBtn.style.display = 'none';
      const promptEvent = deferredPrompt;
      deferredPrompt = null;
      try {
        await promptEvent.prompt();
        await promptEvent.userChoice;
      } catch {
        // Ignore cancelled prompt errors.
      }
    });
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    if (installBtn) {
      installBtn.style.display = 'flex';
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    if (installBtn) {
      installBtn.style.display = 'none';
    }
  });
})();
