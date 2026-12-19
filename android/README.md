# StreamFlix Mobile (Native Android)

A lightweight, native Android stream player built with **Kotlin** and **AndroidX Media3 (ExoPlayer)** — designed with its own **Material 3 Slate & Teal** mobile UI (distinct from the web and desktop apps).

## Features
- **Formats:** HLS (`.m3u8`), DASH (`.mpd`), progressive MP4 / WebM, and extensionless relinker URLs.
- **Engine:** Media3 ExoPlayer `1.4.1` (`media3-exoplayer`, `media3-exoplayer-hls`, `media3-exoplayer-dash`, `media3-ui`).
- **Protocols:** Arbitrary user-supplied `http://` and `https://` streams with cross-protocol redirects enabled.
- **Cleartext HTTP:** Enabled via both `android:usesCleartextTraffic="true"` and `res/xml/network_security_config.xml`.
- **Single-Screen UI:**
  - Fullscreen-capable `PlayerView` (immersive landscape toggle + back-to-exit)
  - URL input with clipboard paste, clear button, format detection badge (`HLS`, `DASH`, `MP4`, `WEBM`, `AUTO`), and scheme indicator
  - Tactile Play/Pause, Stop, and Fullscreen buttons
  - Inline error card with Media3 error codes and Retry button
  - Quick test chips for HLS, DASH, and MP4

## Note on CORS
**CORS is a browser-only security policy and does not apply to native Android HTTP clients.** This app does **not** use a WebView; playback runs directly through Media3's `DefaultHttpDataSource` with:
1. Cleartext HTTP permitted via `network_security_config.xml` and `usesCleartextTraffic="true"`.
2. No `Origin` or `Referer` headers injected that would trigger origin checks.
3. System trust anchors permitted for arbitrary user-supplied HTTPS hosts.

## Build
- **minSdk:** 24 (Android 7.0)
- **targetSdk / compileSdk:** 34 (Android 14)
- **JDK:** 17

Build locally (requires Android SDK + JDK 17):
```bash
cd android
./gradlew assembleDebug
```

Or trigger the GitHub Actions workflow `.github/workflows/build.yml` on push/PR/manual dispatch to build and download the APK artifact automatically.

### Optional Signed Release Build
Add these repository secrets in GitHub → **Settings → Secrets and variables → Actions**:
- `ANDROID_KEYSTORE_BASE64` — Base64-encoded `.jks` / `.keystore` file
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`
