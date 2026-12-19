# StreamFlix Mobile (Native Android v2.6.0)

Full native Android **StreamFlix** IPTV app built in **Kotlin** with **AndroidX Media3 (ExoPlayer)** — featuring its own **Material 3 Slate & Teal** mobile UI (distinct from the web and desktop apps).

## Features
- **All Playlists Included:**
  - **Global** (`iptv-org/index.m3u`, 11k+ channels)
  - **India** (`iptv-org/countries/in.m3u`, 800+ channels)
  - **Italy (Live)** (`iptv-org/countries/it.m3u`, 376 channels)
  - **IT Curated** (bundled offline `assets/iptvitaly.m3u`, 68 channels)
- **Bottom-Nav Mobile Experience:**
  - **Channels:** Playlist switcher chips, instant search, category filters (`All`, `News`, `Sports`, `Entertainment`, `Movies`, `Music & Radio`, `Kids`), pull-to-refresh, and async channel logos (Coil).
  - **Favorites:** Save/remove favorite channels locally.
  - **Recent:** Recently watched channel history with one-tap clear.
  - **Stream URL:** Direct HTTP/HTTPS URL player for HLS (`.m3u8`), DASH (`.mpd`), MP4, and WebM with paste button, format badge, and quick test stream chips.
- **Native Media3 Player (`PlayerActivity`):**
  - Core + HLS + DASH modules (`1.4.1`)
  - Cleartext HTTP permitted via `android:usesCleartextTraffic="true"` and `res/xml/network_security_config.xml`
  - Per-channel `#EXTVLCOPT:http-user-agent` support + cross-protocol `HTTP ↔ HTTPS` redirects
  - Fullscreen immersive landscape mode, **Picture-in-Picture (PiP)**, Prev/Next zapping, Up Next list, Auto-skip failed channels toggle, and inline error card with Retry.
- **No WebView / No CORS Limits:** Playback runs directly through native Android `DefaultHttpDataSource` (CORS is browser-only).

## Build
- `minSdk`: 24 (Android 7.0)
- `targetSdk / compileSdk`: 34 (Android 14)
- `versionName`: `2.6.0` (`versionCode = 2`)
- Built & signed automatically via `.github/workflows/build.yml` on GitHub Actions.
