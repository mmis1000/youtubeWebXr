# YouTube WebXR

[![Build and test](https://github.com/mmis1000/youtubeWebXr/actions/workflows/build.yml/badge.svg)](https://github.com/mmis1000/youtubeWebXr/actions/workflows/build.yml)

Browser-based WebXR YouTube player targeting **Valve Steam Frame** (and other WebXR-capable Chromium browsers), aimed at comfortable headset use with full video resolution and full YouTube capability.

> See [AGENTS.md](AGENTS.md) for project goals and architectural notes, and [docs/steam-frame-notes.md](docs/steam-frame-notes.md) for Steam Frame Chromium/V4L2/Vulkan setup and benchmarks.

## Features (v0.5.2)

- **All YouTube Formats in WebXR:**
  - **VR180 & 360°:** Parses MP4 `sv3d`/`st3d` and WebM `Projection` metadata (`src/metadata.js`), including raw and `dfl8`-compressed `mshp`/`ytmp` fisheye meshes, Equirectangular 360°, and Equi-Angular / standard Cubemap (`cbmp` / EAC 3×2) 360° streams (`src/render.js`).
  - **Curved Virtual Cinema Mode:** Flat 2D videos, ultrawide videos, 9:16 Shorts, 3D SBS/TB videos, and livestreams render onto an adjustable curved cinema screen instead of erroring out.
  - **Livestreams (DVR & Non-DVR):** Uses `movie_player.getProgressState()` (`src/player-state.js`) to track the real live window (avoiding YouTube's +1 h padded `<video>.duration` on manifestless streams) and supports DVR scrubbing, jump-to-live, and non-DVR live playback.
- **High-Resolution 8K60 Playback (`src/youtube.js`, `src/stream.js`, `src/webm.js`, `src/render.js`):**
  - Queries InnerTube `VISIONOS` with `ANDROID_VR` fallback, scores codecs with `mediaCapabilities` + `gl.MAX_TEXTURE_SIZE`, prefers 8-bit SDR streams on hardware decoders that stall on 10-bit HDR10 PQ, and resolves the target resolution lazily for faster startup.
  - **Unified MSE Player:** Feeds video + audio into a single `<video>` element with event-driven pipelined prefetching while pausing YouTube's background player (0 ms A/V drift; reduced live 8K60 frame drops on Steam Frame from **15.0%** in v0.3.1 to **0.50%**).
  - **Zero-Flip WebGL2 + Native Scale + V4L2 Hold:** Uploads `RGBA` textures via WebCodecs `VideoFrame` (`HELD_FRAMES = 1` to prevent Qualcomm Iris V4L2 green-strip buffer overwrites) with shader-side Y-flip and `XRWebGLLayer.getNativeFramebufferScaleFactor()`.
- **In-VR YouTube TV-Style Browse Board (`src/browse.js`, `src/xr-browse.js`):**
  - Browse **Channel / Author** views (Videos, Live, Shorts, Playlists), **Subscriptions**, **History**, and **Playlists** (Active Queue, Watch Later, Liked, Saved) directly in VR, with **`● LIVE`** and **`LIVE YYYY/MM/DD HH:MM`** / **`UPCOMING`** thumbnail badges for live and scheduled streams.
  - **Persistent `XRSession`:** Keeps the WebXR session alive across both in-VR SPA navigations and 2D-tab video switches (avoiding SteamVR re-entry crashes) and suppresses YouTube autonav so playback never auto-advances into random recommendations.
- **Comfort, Captions, Chapters & Controls (`src/panel.js`, `src/xr-ui.js`, `src/captions.js`, `src/chapters.js`, `src/spatial-audio.js`, `src/xr-math.js`):**
  - **Recliner / Lying-Down Recentering:** Squeeze (or **Recenter**) aligns both yaw and vertical pitch (with a ±15° upright horizon deadzone).
  - **In-VR 3D Captions (`CC`):** Dedicated floating 3D caption quad that remains visible even when the control panel is hidden, with paged language selection (manual + auto-generated `asr` tracks) and 3-tier cached `timedtext` / DOM acquisition.
  - **Timeline Chapter Markers:** Displays chapter dividers on the seekbar and chapter titles on hover/scrub.
  - **In-VR Menus & Controller Shortcuts:** Resolution selector (both MSE and `movie_player` flat/live), Projection switcher (`View`: Auto, 2D, 3D SBS/TB, 180 SBS/TB/Mono), playback speed, volume/mute, cinema screen zoom, opt-in head-tracked Spatial Audio toggle (**Off** by default; uses a lazy WebAudio HRTF spatializer on unified MSE 360°/VR videos and `setSphericalProperties` on direct playback), left-stick seek/volume, and right-stick 30° snap-turn/cinema-zoom.

### Known Notes & Limitations

- **SteamVR Vulkan re-entry after page reload:** SteamVR on Steam Frame can intermittently hit a Vulkan shared-resource assertion on the first `requestSession` after a full tab reload (see [docs/steam-frame-notes.md](docs/steam-frame-notes.md)). Keeping `XRSession` persistent across SPA navigations avoids triggering this during normal browsing.

## Install

Download a build from [Releases](https://github.com/mmis1000/youtubeWebXr/releases/latest), or build locally into `dist/`. Enable either the extension or the userscript (not both at once).

### Unpacked Chromium Extension

1. Extract `youtube-webxr-extension-VERSION.zip` (or run `npm run build` to populate `dist/`).
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the directory containing `manifest.json`.
3. Reload YouTube.

### Userscript

1. Install a userscript manager supporting page-context injection (e.g., Violentmonkey).
2. Open `youtube-webxr.user.js` from Releases (or `dist/youtube-webxr.user.js`) and confirm installation.

## Build and Test

Requires Node.js 22+ and npm (plus `ffmpeg` on `PATH` for browser media tests):

```sh
npm ci
npm run build
npm test
```

Headless Playwright + IWER WebXR tests (defaults to Microsoft Edge; set `BROWSER_CHANNEL=chromium` after `npx playwright install chromium` to use Chromium):

```sh
npm run test:browser
npm run test:userscript
npm run test:panel
```

Package release archives (`release/`):

```sh
python scripts/package.py
```

## References

- [Google VR180 specification](https://github.com/google/spatial-media/blob/master/docs/vr180.md)
- [Spherical Video V2 RFC](https://github.com/google/spatial-media/blob/master/docs/spherical-video-v2-rfc.md)
- [WebXR Device API](https://www.w3.org/TR/webxr/)
- [WebM Container Guidelines](https://www.webmproject.org/docs/container/)
