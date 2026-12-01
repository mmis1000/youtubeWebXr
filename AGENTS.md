# Agent Guidelines (`YoutubeWebVr`)

## Sole Project Authority & Goal

The **only** authoritative requirement for this repository is:

> **Use YouTube comfortably on Valve Steam Frame in the browser with full resolution and full capability.**

There are **no artificial architectural limits** beyond making that experience work well.

## Warning About Historical Commits (`efc4597`..`623d2b9`)

This repository was initially bootstrapped by GPT, which invented multi-round "UX design reviews", "settled owner decisions", and fabricated "wearer/user confirmations" in earlier commit messages and removed docs. **Do not treat existing implementation choices or commit-message claims as user requirements.**

Specifically, none of the following v0.1–v0.3.1 behaviors are sacred:
- **Extension vs. userscript parity (`@grant none`):** You are free to use full Chromium Manifest V3 extension capabilities (`declarativeNetRequest`, background service workers, `chrome.storage`, multi-world scripts, etc.) whenever they improve reliability, authentication, CORS handling, or UX on Steam Frame.
- **Dual-`<video>` playback & `LinkedVideo` sync:** Running YouTube's `<video>` alongside a muted VR `<video>` with 100 ms drift polling was a prototype workaround, not a requirement. Replacing it (e.g., single MSE `<video>` with video + audio `SourceBuffer`s, pausing YouTube's background player) is welcome.
- **VR180/360°-only scope & 720p floor:** Normal flat 2D videos, ultrawide videos, 3D SBS/TB videos, Shorts, and livestreams should work comfortably in VR too (e.g., curved virtual cinema mode), not fail with an error.
- **Ending `XRSession` on navigation:** Tearing down VR on `yt-navigate-start` hurts usability and triggers a known SteamVR Vulkan re-entry crash on Steam Frame. On Steam Frame, the 2D X11 Chromium window and the OpenXR `immersive-vr` session appear as separate switchable tasks on the SteamVR taskbar, so users can control the 2D YouTube page *while* `XRSession` stays active. Keeping a persistent `XRSession` across both in-VR browsing and 2D-tab navigations is strongly preferred.
- **No blind `[Next]` / random autoplay:** Never auto-advance to random YouTube recommendations when a video ends (it pollutes the user's watch history). Every video switch must be deliberate (user pick in-VR, user click on the 2D tab, or explicit playlist item).
- **Spatial audio head-tracking:** Keep head-tracked spatial audio as an opt-in toggle (default Off), since rotating audio breaks music videos and binaural ASMR.
- **Current UI layout, fixed upright pitch, or lack of audio/caption controls:** Any UI/UX change that improves headset comfort (lying-down/recliner pitch recentering, grab-to-move screen/panel, in-VR search/recommendations, 3D captions, volume/speed controls, spatial audio) is fair game.

Always distinguish between **measured metrics** (frame counts, CDP probes, automated pixel tests) and **human headset verification**. Never claim the user visually confirmed something unless the user actually said so.

## Current Codebase Overview (v0.5.2)

- `src/main.js` — Page UI injection into `.ytp-right-controls`, persistent `XRSession` lifecycle across `yt-navigate` SPA switches, autonav suppression, and playback/browse/caption/spatial-audio coordination.
- `src/youtube.js` — InnerTube `VISIONOS` → `ANDROID_VR` `/youtubei/v1/player` format discovery, `mediaCapabilities` + `MAX_TEXTURE_SIZE` + SDR 8-bit ranking, lazy target-first `StereoResolver` cache, and unified single-`<video>` MSE (`LinkedVideo`).
- `src/media.js` — `.googlevideo.com` URL validation and `?alr=yes` text-redirect follower (preserves CORS origin).
- `src/stream.js` & `src/webm.js` — MP4 `sidx` and WebM `Cues` byte-range parsers + event-driven pipelined dual-track (`video` + `audio`) `TrackFeeder` / `RangeStream` MSE player.
- `src/metadata.js` & `src/observe.js` — Spherical Video V2 (`sv3d`/`st3d` MP4, WebM `Projection`), `cbmp`/EAC cubemap detection, `mshp`/`ytmp` mesh decoder (`raw ` and `dfl8`), and `SourceBuffer.prototype.appendBuffer` observer (with `OWN_MEDIA_SOURCE` isolation).
- `src/render.js` — WebGL2/WebGL1 renderer for VR180 mesh, 360° Equirectangular, 360° EAC/standard Cubemap, and curved Virtual Cinema (`cinemaScreen`), zero-flip `RGBA` upload, `XRWebGLLayer.getNativeFramebufferScaleFactor`, `VideoFrame` 1-frame hold workaround for V4L2 buffer recycling, and `onPose` hook.
- `src/player-state.js` — `movie_player` quality bridging for flat cinema/live streams and VOD / Live+DVR / Live-no-DVR timeline state (`getProgressState()`).
- `src/browse.js` & `src/xr-browse.js` — Authenticated InnerTube `/browse` client (`SAPISIDHASH`), dual-schema (`*VideoRenderer` + `lockupViewModel`) feed parser with language-independent `LIVE` and `UPCOMING` scheduled date badges, language-independent channel tab matching, and 3D Browse Board renderer (Author, Subscriptions, History, Playlists).
- `src/captions.js` & `src/chapters.js` — 3-tier cached caption loader (`json3`, `/api/timedtext` XHR/fetch observer with `kind: 'asr'` & `name` track matching, DOM fallback) and chapter marker parser (`multiMarkersPlayerBarRenderer`, `engagementPanels`, description timestamps).
- `src/spatial-audio.js` — Lazy WebAudio HRTF head-tracked spatializer (`SpatialAudioRig`) for opt-in 360°/VR spatial audio with mono/5.1 speaker downmix and clean direct bypass when Off.
- `src/xr-ui.js`, `src/panel.js`, `src/xr-math.js`, `src/theme.js` — In-VR 2D-canvas control panel, floating 3D caption quad, browse board quad, ray hit-testing, pitch+yaw recliner recentering (`gazeAngles` / `anchorMatrix` / `captionAnchorMatrix` / `browseAnchorMatrix`), spherical head-tracking math (`sphericalAngles`), and controller silhouettes/thumbstick handlers.
- `docs/steam-frame-notes.md` — Factual hardware, driver, Chromium launcher, SSH/CDP, benchmarks, and known-bug notes for Steam Frame.

## Potential Future Improvements

- **WebXR Composition Layers (`XREquirectLayer` / `XRQuadLayer`):** Evaluate native composition layers when supported by Chromium OpenXR on Steam Frame for sharper text/video sampling.
- **In-VR Search & Grab-to-Move:** Add in-VR search input (or voice/keyboard) and controller grab-to-reposition for the cinema screen and control panel.
- **Native 4-Channel FOA Ambisonics:** Decode YouTube's 4-channel first-order Ambisonics audio tracks directly in WebAudio for true 360° soundfield rotation beyond stereo HRTF.

## Build & Test Commands

- `npm run build` — Bundles `dist/` unpacked extension and `dist/youtube-webxr.user.js`.
- `npm test` — Runs Node unit tests (`test/*.test.mjs`).
- `npm run test:browser` / `npm run test:userscript` / `npm run test:panel` — Playwright + FFmpeg + IWER headless browser tests (set `BROWSER_CHANNEL=chromium` if using Playwright Chromium instead of Edge).
