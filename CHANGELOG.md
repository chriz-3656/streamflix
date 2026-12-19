# Changelog

All notable changes to **StreamFlix** are documented in this file.

## [2.8.0] - 2026-12-19

### Added
- **Auto-Update Detection (Android)**: Checks GitHub Releases quietly on startup for newer APK releases.
- **Update Checker in Settings (Android)**: Displays current version, auto-check switch, and manual **Check for Updates** button.
- **In-App APK Download & Installer**: Downloads updates with a live progress dialog (`%` and MB), guides users through Android 8+ *Install unknown apps* permission, and launches the system installer via scoped `FileProvider`.
- **Conflict-Free Upgrades**: Keeps `com.streamflix.mobile` application ID and signing key consistent while incrementing `versionCode = 4`.
- **Auto APK Cleanup**: Automatically removes downloaded `.apk` / `.tmp` files from `cacheDir/updates/` on launch after upgrading.
- **Post-Update Changelog Dialog**: Shows the latest release changelog once right after updating completes.

## [2.7.0] - 2026-12-19

### Added
- **Native Android App (`StreamFlix-v2.7.0.apk`)**: Full Kotlin + AndroidX Media3 (`1.4.1`) app with HLS (`.m3u8`), DASH (`.mpd`), MP4, and WebM playback — no WebView and no browser CORS limits.
- **Website Theme, Logo & Splash Screen (Android)**: Obsidian (`#090A0F`) & red (`#E50914`) UI matching the website, real `streamflix-icon.png` launcher/header logo, and animated `SplashActivity`.
- **14 Regions & 11 Languages (Android)**: Global, India, Italy (Live), Italy (Curated offline), USA, UK, UAE, Spain, France, Germany, Brazil, Canada, Japan, South Korea + English, Hindi, Malayalam, Tamil, Telugu, Italian, Spanish, French, German, Arabic, Portuguese.
- **Settings, Cache Management & Creator Links (Android)**: Live disk cache size readout with clear buttons, Auto-skip & Auto-PiP toggles, and links to Website, GitHub, Releases, Email, Instagram, and tap-to-copy Discord.
- **Draggable Mini-Player & Auto-PiP (Android)**: Movable in-app floating video window plus automatic Android Picture-in-Picture when pressing Home.
- **Website Download Page Upgrades**: Added Android APK card, combined Linux `.deb` + `AppImage` into a single card with two buttons, added **live GitHub download counts** (`js/download-stats.js`), and added an **Upcoming Builds** roadmap (standalone native Windows & Linux apps with built-in player engine replacing the Electron wrapper).
- **Android APK Recommendation Notice (`js/apk-promo.js`)**: Dismissible inline banner on the homepage and subtle floating notice on the player page encouraging web viewers to install the native APK for smoother playback and zero CORS issues.

## [2.6.0] - 2026-12-19

### Added
- **Italy IPTV Playlists**: Switched **Italy (Live)** to `https://iptv-org.github.io/iptv/countries/it.m3u` (376 channels, ~76% live HLS) while preserving the uploaded 68-channel `playlists/iptvitaly.m3u` as **Italy (Curated)** with `#EXTVLCOPT` parsing and extensionless relinker URL support.
- **Shared Utility Module (`js/utils.js`)**: Centralized M3U parsing, HTML escaping, URL sanitization, TTL-aware `localStorage` caching, favorites, recently watched, and player settings.
- **Working Quick Actions in Player**: Wired up **Favorites**, **Recent**, and a **Player Settings** modal (auto-skip toggle, live status probing toggle, relay mode selector, and cache clear).
- **Inline Favorite Buttons**: Star/heart channels directly from homepage cards or the player overlay.
- **Verification Script & CI/Release Workflow**: Added `scripts/verify.js` and `.github/workflows/ci-release.yml` to verify code, build Windows (`.exe`) and Linux (`.deb`, `.AppImage`) executables, generate SHA-256 checksums, and publish releases with changelogs.

### Changed
- **Fast, Lightweight UI Redesign**: Replaced the bloated stylesheet (~1,800 lines) with a clean, compact design system (~650 lines), removed the 2.85s blocking splash screen, switched to system-first fonts, and added quick playlist switcher pills (`Global`, `India`, `Italy`) and category filter chips.
- **Lightweight Live Status Probing**: Switched status probes from full stream `GET` requests to `HEAD` (with `Range: bytes=0-0` fallback) and added cache pruning.
- **Electron Packaging**: Added `about.html`, `404.html`, `playlists/`, `sw.js`, `manifest.webmanifest`, and `CHANGELOG.md` to `package.json` `build.files`.
- **Service Worker (`v5`)**: Updated `APP_SHELL` to include all core pages, `js/utils.js`, and `playlists/iptvitaly.m3u`, and switched install caching to `Promise.allSettled`.

### Fixed
- **Relay Status Probe Bug**: Fixed dead reference to undefined properties (`this.relayEnabled`, `this.relayEndpoint`, `this.isHttpStreamUrl`) in `js/homepage.js`.
- **HLS Error Null Dereference**: Guarded `data.response` access before reading `data.response.code` in `js/netflix-player.js`.
- **Relay Detection Race**: Player now awaits bounded relay health detection before starting requested stream playback.
- **Channel ID Collisions**: Replaced sequential array indices with deterministic URL hashes so favorites and history stay consistent across playlists.
- **Category Filters**: Fixed "News & Sports" and "Kids & Family" chips to match all advertised groups.
- **Auto-Skip & Keyboard Handling**: Canceled pending auto-skip timers on manual channel switch, synced YouTube mode behavior, and added `preventDefault` for uppercase shortcut keys.
- **Duplicate PWA Listener**: Fixed duplicate `click` listener registration inside `beforeinstallprompt`.
- **Repository Hygiene**: Removed 38 stray `:Zone.Identifier` metadata files and unused legacy files (`js/player.js`, `js/fixed-player.js`, `css/style.css`, `splash-preview.html`, `test-channels.html`).

### Security
- **SSRF & Redirect Hardening**: Blocked `0.0.0.0/8`, full `127.0.0.0/8`, `100.64.0.0/10`, `169.254.0.0/16`, bracketed IPv6 (`[::1]`), unique-local/link-local IPv6, IPv4-mapped IPv6, legacy integer/hex/octal IPs, DNS resolutions to private IPs (Express relay), embedded credentials, and blocked ports. Enforced manual redirect re-validation up to 5 hops.
- **XSS Prevention**: Replaced untrusted `innerHTML` interpolation with safe DOM creation (`textContent`) and URL protocol validation.
- **Static File Protection**: Restricted Express static serving to explicit public files and directories (no longer exposes `server.js`, `package.json`, `lib/`, `desktop/`, or `worker/`).
- **Electron Hardening**: Re-enabled `webSecurity: true`, disabled `allowRunningInsecureContent`, validated `shell.openExternal` protocols, and ensured clean server shutdown in `before-quit`.
- **Pinned CDN Assets with SRI**: Pinned `hls.js@1.5.20` and added SHA-384 `integrity` attributes for `hls.js` and Font Awesome.
- **Express Relay Stability**: Fixed premature request abort (`res.on('close')` check), avoided forwarding mismatched `content-length` for compressed streams, enabled `trust proxy`, and prevented error bodies from being rewritten as `.m3u8`.

## [2.3.0] - 2026-02-19
- Added Electron desktop wrapper with built-in local relay and Cloudflare Worker relay starter.
- Added PWA manifest, service worker, downloads page, and Windows/Linux release builds.
