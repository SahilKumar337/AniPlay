# 🎬 AniPlay — Native 120Hz Android Anime Client

AniPlay is a modern, fast, ad-free anime discovery, tracking, and streaming client for Android (`v5.2.0`), powered by **React Native New Architecture (Fabric & Hermes)**, **C++ JSI**, **Android Media3 ExoPlayer**, **Cloudflare Workers + Pages**, and **Supabase Cloud Sync**.

<p align="center">
  <a href="https://sahilkumar337.github.io/AniPlay/"><strong>⬇️ Quick Download Latest APK (v5.2.0 · 66.6 MB)</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/SahilKumar337/AniPlay/releases/tag/v5.2.0"><strong>📦 GitHub Release v5.2.0</strong></a>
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

## 🌟 Key Features (`v5.2.0` — Full `v5.1.0 → v5.2.0` Highlights)

* **⚡ Faster `S1 / S2 / S3` Streaming & Failover (`v5.2`):** Clean `S1 / S2 / S3` server layout with single-request edge resolving, native `720p` HLS prefetching, smarter CDN ranking, and zero-stall multi-mirror failover.
* **🎧 Smarter Audio & Auto-Select Dub (`v5.2`):** Added an **Auto-Select Dub** setting, automatic **Sub → Dub** fallback when Sub is unavailable on load, duplicate-audio protection on Dub streams, and fixed the missing `Subtitled (SUB)` bar on Sub-only shows.
* **🎯 Accurate Quality Selection (`v5.2`):** Removed broken ghost / trick-play qualities (such as `360p 0.0 Mbps`) and mislabeled resolutions, with automatic revert to **Auto** if a chosen quality stalls or fails.
* **📥 Instant Single-Pass MP4 Downloads (`v5.2`):** Direct **Media3** muxing with zero temp files, synced in-app & notification progress percentages, real decoded quality labels, and cleaner download lists.
* **🚀 Near-Instant Anime Details & Fresh Episodes (`v5.2`):** Status-aware **Cloudflare Pages** sharded CDN (`20k+` anime), finger-down card prewarming, 0ms local cache hits, and automatic live detection when newly released episodes air.
* **🔄 Self-Healing Catalog & Auto-Fixes (`v5.2`):** 12-hour automated catalog refreshes, remote slug/override hot-fixes without requiring a new APK, plus **Harem** filter in Browse & Search.
* **🛠️ UI, Stability & Native 120Hz Engine (`v5.0–v5.2`):** React Native `0.88.1` (Fabric & Hermes), **C++ JSI** storage, **Media3 ExoPlayer** with PiP, `0.25x–4.0x` speed, Live Sub Sync, fixed Help & Feedback editor, **Supabase** cloud sync, and durable offline sync outbox.
* **🔐 Zero-Loss Upgrade:** Signed universal APK (`arm64-v8a` + `armeabi-v7a` + `x86_64`) installs directly over `v5.1.0`, `v5.0.0`, and `v1.6.1` while keeping all local data intact.

---

## 🛠️ Tech Stack & Architecture

* **Mobile App:** React Native `0.88.1` (New Architecture / Fabric / Hermes), Kotlin (`AniPlayNativeModule`), C++ JSI (`AniPlayEngineJSI`), Reanimated 4, FlashList, Expo Image
* **Video & Offline Pipeline:** Android **Media3 ExoPlayer**, Adaptive Bitrate + slow-network guard, TS/ADTS-to-MP4 remuxer, `MediaStore` export, Picture-in-Picture
* **Edge & Cloud Backend:** **Cloudflare Workers + D1/KV** for sub-15ms stream/slug resolution & CDN QoE health scoring, plus **Supabase** (PostgreSQL, Auth, Push Notifications)
* **Catalog & Updates:** **AniList** GraphQL API & automated **GitHub Releases** (`update.json`) OTA updates

---

## 📲 Installation

1. Open **[AniPlay Download Page](https://sahilkumar337.github.io/AniPlay/)** (or download **`AniPlay.apk`** directly from **[v5.2.0 Releases](https://github.com/SahilKumar337/AniPlay/releases/tag/v5.2.0)**).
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