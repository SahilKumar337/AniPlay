# 🎬 AniPlay — Native 120Hz Android Anime Client

AniPlay is a modern, fast, ad-free anime discovery, tracking, and streaming client for Android (`v5.1.0`), powered by **React Native New Architecture (Fabric & Hermes)**, **C++ JSI**, **Android Media3 ExoPlayer**, **Cloudflare Workers**, and **Supabase Cloud Sync**.

<p align="center">
  <a href="https://sahilkumar337.github.io/AniPlay/"><strong>⬇️ Quick Download Latest APK (v5.1.0 · 66.4 MB)</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/SahilKumar337/AniPlay/releases/tag/v5.1.0"><strong>📦 GitHub Release v5.1.0</strong></a>
</p>

---

## 📱 v5.0.0 Screenshots & Walkthrough

| **Home & Continue Watching** | **Anime Details & Airing Alerts** | **Episodes & Offline Downloads** |
| :---: | :---: | :---: |
| <img src="assets/screenshots/home_v5.jpg" width="220" alt="Home Spotlight & Continue Watching"> | <img src="assets/screenshots/details_v5.jpg" width="220" alt="Anime Details & Airing Schedule"> | <img src="assets/screenshots/episodes_v5.jpg" width="220" alt="Episode List & Offline Downloads"> |
| **Spotlight & Continue Watching**<br>Hero carousel with instant ratings, genre tags, Continue Watching progress bars, personalized recommendations, and a frosted capsule navbar. | **Details & Airing Countdown**<br>Dynamic blurred hero art, upcoming episode release countdown with **Remind** alerts, one-tap Play, Download, Bookmark, and Favorite controls. | **Rich Episode Browser**<br>Visual episode cards with synopses, current-episode markers, grid/list layout switch, and per-episode offline download triggers. |

<br>

| **Media3 Player HUD & Sub Sync** | **Clean Playback & Server Hub** |
| :---: | :---: |
| <img src="assets/screenshots/player_hud_v5.jpg" width="220" alt="Media3 Player HUD & Sub Sync"> | <img src="assets/screenshots/player_clean_v5.jpg" width="220" alt="Clean Player & Server Selector"> |
| **Media3 HUD & Live Sub Sync**<br>Hardware-accelerated playback with **Picture-in-Picture (PiP)**, live **Sub Sync** delay offset, styled captions, `0.25x–4.0x` pitch-safe playback speeds, and **Auto** quality selection. | **Edge-to-Edge Video & Multi-Server**<br>Distraction-free playback paired with instant **SUB / DUB** switching and non-destructive multi-server routing. |

---

## 🌟 Key Features (`v5.1.0` — Full `v1.6.1 → v5.1.0` Changelog)

* **⚡ Rebuilt Native 120Hz Engine (`v5.0 → v5.1`):** Powered by React Native `0.88.1` (Fabric & Hermes), **Reanimated 4**, **FlashList**, and a custom **C++ JSI** storage/search engine (`AniPlayEngineJSI`) for instant launches and smooth 120Hz scrolling.
* **🎬 Android Media3 ExoPlayer Pipeline:** Supports **Picture-in-Picture (PiP)**, background playback audio, pitch-safe `0.25x–4.0x` playback speeds, smart bandwidth prioritization on slow mobile networks, and sticky **SUB / DUB** track locking.
* **💬 Live Sub Sync & Caption Styling:** Adjust subtitle timing live during playback and customize font size, color, background opacity, and screen position.
* **📥 Clean Offline MP4 + `.srt` Downloads:** Remuxes video and audio cleanly into synced `.mp4` files with external `.srt` subtitles and exports straight to your phone's **Videos** gallery for offline viewing.
* **🔐 Fixed Auth & Zero-Loss `v1.6.1` Upgrade (`v5.1`):** Full Hermes **S256 PKCE** crypto fixes Sign Up & Forgot Password, built-in **Supabase** cloud sync keeps Watchlist, Favorites, History, Progress & Comments synced, and in-place upgrades over `v1.6.1` & `v5.0.0` migrate all local data automatically.
* **🎫 Direct Help & Feedback + My Tickets (`v5.1`):** Submit broken streams, bugs, or anime requests directly to the developer with working **My Tickets** tracking and official **Aniplay DEV** replies.
* **🧠 Smarter Stream & Refresh Detection (`v5.1`):** Multi-episode & ongoing shows stay playable on refresh while unreleased theatrical movies show accurate streaming availability.
* **📅 Global Timezone Schedule & Alerts:** 14-day release schedule powered by **AniList** GraphQL with automatic local timezone conversion, unread release alerts, and episode reminders.
* **🛡️ Universal Multi-ABI & Built-in Auto-Updater:** Signed universal APK (`arm64-v8a` + `armeabi-v7a` + `x86_64`) with in-app **GitHub Releases** force/OTA update support.

---

## 🛠️ Tech Stack & Architecture

* **Mobile App:** React Native `0.88.1` (New Architecture / Fabric / Hermes), Kotlin (`AniPlayNativeModule`), C++ JSI (`AniPlayEngineJSI`), Reanimated 4, FlashList, Expo Image
* **Video & Offline Pipeline:** Android **Media3 ExoPlayer**, Adaptive Bitrate + slow-network guard, TS/ADTS-to-MP4 remuxer, `MediaStore` export, Picture-in-Picture
* **Edge & Cloud Backend:** **Cloudflare Workers + D1/KV** for sub-15ms stream/slug resolution & CDN QoE health scoring, plus **Supabase** (PostgreSQL, Auth, Push Notifications)
* **Catalog & Updates:** **AniList** GraphQL API & automated **GitHub Releases** (`update.json`) OTA updates

---

## 📲 Installation

1. Open **[AniPlay Download Page](https://sahilkumar337.github.io/AniPlay/)** (or download **`AniPlay.apk`** directly from **[v5.1.0 Releases](https://github.com/SahilKumar337/AniPlay/releases/tag/v5.1.0)**).
2. Tap the downloaded APK — existing **`v1.6.x`** users can update **directly in place** without uninstalling (your Watchlist, Favorites, History, Episode Progress, Settings, and Login migrate automatically).
3. If Android asks for **"Allow from this source"**, turn it **ON** and tap **Install**.

---

## 🔒 Privacy & Transparency

* Watchlist, progress, settings, and playback history stay cached locally on your device via C++ JSI storage, with optional cloud sync only when you choose to sign into a Supabase account.
* Anonymous CDN health metrics contain no personal identifiers and are used solely to prioritize reliable video servers.
---

## 🧑‍💻 Building from Source

```bash
npm install
cp .env.example .env
# Android User Release APK:
cd android && ./gradlew assembleUserRelease
```