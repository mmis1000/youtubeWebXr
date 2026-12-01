import { decodeMesh } from './metadata.js';
import { observeMedia } from './observe.js';
import { Player, sphere, cinemaScreen, layoutLabel } from './render.js';
import { StereoResolver, LinkedVideo, waitForFrame, MIN_VR_HEIGHT } from './youtube.js';
import {
  getCurrentVideoInfo, fetchAuthorView, fetchSubscriptions, fetchHistory,
  fetchPlaylistsHub, fetchPlaylistItems, fetchActiveQueue, fetchContinuation
} from './browse.js';
import { BROWSE_PAGE_SIZE } from './xr-browse.js';
import { parsePlayerQualities, parseCurrentPlayerQuality, computeTimelineState } from './player-state.js';
import { extractCaptionTracks, fetchCaptionTrack, activeCaptionText, observeTimedText, readDomCaptionText, matchPlayerCaptionTrack } from './captions.js';
import { extractChapters } from './chapters.js';
import { SpatialAudioRig } from './spatial-audio.js';
import { version } from '../extension/manifest.json';
import { colors, fontStack } from './theme.js';
import { seekTarget, sphericalAngles } from './xr-math.js';

const STORAGE_KEY = 'youtube-webxr:last-resolution';
const CINEMA_SCALE_KEY = 'youtube-webxr:cinema-scale';
if (!window.__youtubeWebXRLoaded && window.MediaSource && window.SourceBuffer) {
  window.__youtubeWebXRLoaded = true;
  install();
}

function install() {
  let video, source, stereo, spec, ui, loadController, browseController;
  let generation = 0, entryGeneration = 0, mode = 'auto', busy = false, error = '', status = '';
  let qualities = [], quality = 0, targetQuality = 1080, requestedQuality = 1080, xrSupported = false;
  let playerQualityMap = new Map();
  let cinemaScale = 1, loadedVideoId = '', savedAutonav = null;
  let captionTracks = [], captionTrackId = '', captionCues = [], captionGen = 0;
  const timedTextCache = new Map();
  let chapters = [], extrasVideoId = '';
  let spatialAudio = false, lastSpatialAt = 0;
  const spatialRig = new SpatialAudioRig();
  let intendedPlaying = false, restorePlaying = false, started = false, navigating = false, detailsOpen = false;
  let removeVideoListeners = () => {};
  const resolver = new StereoResolver();
  let lastDiagnosticsAt = -Infinity, attachTimer = 0;

  const browse = {
    open: false, tab: 'subscriptions', channelId: '', authorLabel: '', heading: 'Subscriptions',
    subTabs: [], activePlaylistId: '', items: [], continuation: '', page: 0,
    loading: false, error: '', notice: '', currentVideoId: '', version: 0
  };

  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY));
    if (Number.isInteger(saved) && saved > 0 && saved <= 16384) targetQuality = Math.max(MIN_VR_HEIGHT, saved);
    const savedScale = Number(localStorage.getItem(CINEMA_SCALE_KEY));
    if (Number.isFinite(savedScale) && savedScale >= 0.5 && savedScale <= 2.0) cinemaScale = savedScale;
  } catch {}
  const id = () => {
    const u = new URL(location.href);
    const shorts = u.pathname.match(/^\/shorts\/([\w-]{11})/);
    return u.searchParams.get('v') || shorts?.[1] || '';
  };
  const activeVideo = () => (stereo?.unified ? stereo.video : video);
  const timeline = (active = activeVideo()) => {
    const mp = document.getElementById('movie_player');
    const pr = mp?.getPlayerResponse?.() || window.ytInitialPlayerResponse;
    const currentId = id();
    const vd = (!currentId || !pr?.videoDetails?.videoId || pr.videoDetails.videoId === currentId) ? pr?.videoDetails : null;
    const progress = !stereo ? mp?.getProgressState?.() : null;
    return computeTimelineState(active, vd, mp?.getVideoData?.(), progress);
  };
  const syncPlayerQualities = () => {
    if (stereo) return;
    const mp = document.getElementById('movie_player');
    const parsed = parsePlayerQualities(mp);
    playerQualityMap = parsed.byHeight;
    if (parsed.heights.length) qualities = parsed.heights;
  };
  const syncVideoExtras = () => {
    const currentId = id();
    if (!currentId) return;
    const mp = document.getElementById('movie_player');
    const pr = mp?.getPlayerResponse?.() || window.ytInitialPlayerResponse;
    if (!pr?.videoDetails) return;
    if (pr.videoDetails.videoId && pr.videoDetails.videoId !== currentId) return;
    const appData = document.querySelector('ytd-app')?.data?.response
      || document.querySelector('ytd-watch-flexy')?.__data?.data
      || window.ytInitialData;
    const dur = Number(pr.videoDetails.lengthSeconds) || activeVideo()?.duration || 0;
    if (extrasVideoId !== currentId) {
      extrasVideoId = currentId;
      captionTrackId = ''; captionCues = []; ++captionGen;
      captionTracks = extractCaptionTracks(pr);
      if (captionTracks.length) { try { mp?.loadModule?.('captions'); } catch {} }
      chapters = extractChapters(appData, pr.videoDetails.shortDescription || '', dur);
    } else {
      if (!captionTracks.length) {
        const tracks = extractCaptionTracks(pr);
        if (tracks.length) {
          captionTracks = tracks;
          try { mp?.loadModule?.('captions'); } catch {}
        }
      }
      if (!chapters.length) {
        const nextChapters = extractChapters(appData, pr.videoDetails.shortDescription || '', dur);
        if (nextChapters.length) chapters = nextChapters;
      }
    }
  };
  const resetSpatialAudio = () => {
    spatialRig.setEnabled(false);
    try {
      document.getElementById('movie_player')?.setSphericalProperties?.({ yaw: 0, pitch: 0, roll: 0 });
    } catch {}
  };
  const countTracksForLang = lang => captionTracks.filter(t => t.lang === lang).length;
  const trackCacheKey = (videoId, track) => {
    const kind = track.isAuto ? 'asr' : '';
    let name = '';
    try { name = new URL(track.baseUrl, 'https://www.youtube.com').searchParams.get('name') || ''; } catch {}
    return `${videoId}|${track.lang}|${kind}|${name}`;
  };
  const lookupCachedCaptions = (videoId, track) => {
    if (!videoId || !track) return null;
    const exactKey = trackCacheKey(videoId, track);
    if (timedTextCache.has(exactKey)) return timedTextCache.get(exactKey);
    if (countTracksForLang(track.lang) === 1) {
      const looseKey = `${videoId}|${track.lang}`;
      if (timedTextCache.has(looseKey)) return timedTextCache.get(looseKey);
    }
    return null;
  };
  observeTimedText(({ videoId, lang, kind, name, tlang, cues }) => {
    if (!cues?.length || tlang) return;
    const vid = videoId || id();
    if (vid && lang) {
      if (timedTextCache.size > 24) timedTextCache.clear();
      timedTextCache.set(`${vid}|${lang}|${kind || ''}|${name || ''}`, cues);
      if (!timedTextCache.has(`${vid}|${lang}`)) timedTextCache.set(`${vid}|${lang}`, cues);
    }
    if (!captionTrackId) return;
    if (videoId && videoId !== id()) return;
    const selected = captionTracks.find(t => t.id === captionTrackId);
    if (!selected) return;
    if (lang && selected.lang && selected.lang !== lang) return;
    if (countTracksForLang(selected.lang) > 1) {
      let selectedName = '';
      try { selectedName = new URL(selected.baseUrl, 'https://www.youtube.com').searchParams.get('name') || ''; } catch {}
      if (selected.isAuto !== (kind === 'asr') || selectedName !== (name || '')) return;
    }
    captionCues = cues;
  });
  const state = () => {
    const active = activeVideo();
    const info = getCurrentVideoInfo();
    const tl = timeline(active);
    syncVideoExtras();
    browse.currentVideoId = info.videoId;
    const mp = document.getElementById('movie_player');
    const spatialAudioSupported = !spec?.cinema && Boolean(active) && (
      spatialRig.supported || (!stereo?.unified && typeof mp?.setSphericalProperties === 'function')
    );
    if (spatialAudio && !spatialAudioSupported) { spatialAudio = false; resetSpatialAudio(); }
    const currentTime = active?.currentTime || 0;
    const captionText = captionTrackId
      ? (activeCaptionText(captionCues, currentTime) || (!stereo ? readDomCaptionText() : ''))
      : '';
    return {
      title: info.title || 'YouTube WebXR',
      author: info.author || '',
      channelId: info.channelId || '',
      time: currentTime, duration: active?.duration || 0, paused: busy ? !intendedPlaying : active?.paused ?? true,
      isLive: tl.isLive, seekable: tl.seekable, seekStart: tl.seekStart, seekEnd: tl.seekEnd, atLiveHead: tl.atLiveHead,
      volume: active?.volume ?? 1, muted: !!active?.muted, playbackRate: active?.playbackRate || 1,
      cinema: !!spec?.cinema, cinemaScale,
      projectionMode: mode,
      captionTracks, captionTrackId,
      captionText,
      chapters,
      spatialAudio, spatialAudioSupported,
      quality, qualities, requestedQuality, busy, error, status, layout: spec?.layout || 'VR',
      browse
    };
  };
  const player = new Player(message => { status = message; update(); }, () => finish(), {
    state, action,
    onPose: (matrix, heading, pitch, now) => {
      if (!spatialAudio || spec?.cinema) return;
      const active = activeVideo();
      const mp = document.getElementById('movie_player');
      const useNativeSpherical = !stereo?.unified && typeof mp?.setSphericalProperties === 'function';
      if (useNativeSpherical) {
        if (now - lastSpatialAt >= 40) {
          lastSpatialAt = now;
          try {
            const angles = sphericalAngles(matrix, heading, pitch);
            mp.setSphericalProperties({ yaw: angles.yaw, pitch: angles.pitch, roll: angles.roll, enableOrientationSensor: false });
          } catch {}
        }
      } else if (spatialRig.supported && active) {
        if (!spatialRig.enabled || spatialRig.video !== active) spatialRig.setEnabled(true, active);
        spatialRig.updateOrientation(matrix, heading, pitch);
      }
    },
    error: e => { error = e.message; status = error; update(); }
  });
  const lookup = observeMedia(() => queueMicrotask(refresh));

  function suppressAutonav(enable) {
    const mp = document.getElementById('movie_player');
    if (!mp?.setAutonavState) return;
    try {
      if (enable) {
        if (savedAutonav === null) {
          const toggle = document.querySelector('.ytp-autonav-toggle-button');
          const wasOn = typeof mp.getAutonavState === 'function'
            ? mp.getAutonavState() === 2
            : toggle?.getAttribute('aria-checked') === 'true';
          savedAutonav = wasOn ? 2 : 1;
        }
        mp.setAutonavState(1);
      } else if (savedAutonav !== null) {
        if (savedAutonav === 2) mp.setAutonavState(2);
        savedAutonav = null;
      }
    } catch {}
  }

  function remember() {
    if (!player.session || !quality || mode !== 'auto') return;
    targetQuality = quality;
    try { localStorage.setItem(STORAGE_KEY, String(quality)); } catch {}
  }
  function syncBackToOriginal() {
    if (stereo?.unified && !navigating && video?.isConnected && Number.isFinite(stereo.video.currentTime) && Number.isFinite(video.duration)) {
      video.currentTime = Math.min(stereo.video.currentTime, Math.max(0, video.duration - 0.01));
    }
  }
  function clearMediaOnly(message = '') {
    ++generation;
    loadController?.abort(); loadController = null;
    resolver.clear();
    stereo?.dispose(); stereo = null; spec = null;
    player.setSource(null);
    captionTracks = []; captionTrackId = ''; captionCues = []; ++captionGen;
    chapters = []; extrasVideoId = '';
    if (spatialAudio) { spatialAudio = false; resetSpatialAudio(); }
    busy = false; quality = 0; qualities = []; error = ''; status = message;
    update();
  }
  function finish(resume = true) {
    ++generation; ++entryGeneration;
    const restore = started ? intendedPlaying : restorePlaying;
    const wasUnified = !!stereo?.unified;
    const shouldRestore = busy || !!error || wasUnified;
    syncBackToOriginal();
    browseController?.abort(); browseController = null;
    browse.open = false;
    loadController?.abort(); loadController = null;
    resolver.clear();
    stereo?.dispose(); stereo = null; spec = null;
    captionTrackId = ''; captionCues = []; ++captionGen; extrasVideoId = '';
    if (spatialAudio) { spatialAudio = false; resetSpatialAudio(); }
    busy = false; started = false; quality = 0; loadedVideoId = ''; error = ''; status = '';
    suppressAutonav(false);
    if (shouldRestore && resume && !navigating && video?.isConnected) {
      if (restore) video.play().catch(() => {}); else video.pause();
    }
    update();
  }
  function exit() { const active = player.active; player.stop(); if (!active) finish(); }
  function mediaError(e, controller, token) {
    if (controller !== loadController || token !== generation) return;
    resolver.clear();
    if (busy) { controller.abort(e); return; }
    error = e.message || String(e); status = error; activeVideo()?.pause(); video?.pause(); player.setSource(null); update();
  }

  async function loadBrowseTab(tab, opts = {}) {
    browseController?.abort();
    const ctrl = browseController = new AbortController();
    const info = getCurrentVideoInfo();
    browse.tab = tab;
    browse.loading = true;
    browse.error = '';
    browse.notice = '';
    browse.items = [];
    browse.continuation = '';
    browse.page = 0;
    browse.subTabs = [];
    browse.activePlaylistId = opts.playlistId || '';
    if (opts.channelId) browse.channelId = opts.channelId;
    else if (info.channelId && !browse.channelId) browse.channelId = info.channelId;
    if (opts.authorLabel) browse.authorLabel = opts.authorLabel;
    else if (info.author && !browse.authorLabel) browse.authorLabel = info.author;
    browse.heading = tab === 'author' ? (browse.authorLabel || 'Channel')
      : tab === 'subscriptions' ? 'Subscriptions'
      : tab === 'history' ? 'History'
      : opts.playlistTitle || 'Playlists';
    browse.version++;
    try {
      let res;
      if (tab === 'author') {
        const targetChannel = opts.channelId || browse.channelId || info.channelId;
        browse.channelId = targetChannel;
        res = await fetchAuthorView(targetChannel, opts.params || '', ctrl.signal);
        if (ctrl.signal.aborted) return;
        browse.heading = res.title;
        browse.authorLabel = res.title;
        browse.channelId = res.channelId;
        browse.subTabs = res.tabs || [];
      } else if (tab === 'subscriptions') {
        res = await fetchSubscriptions(ctrl.signal);
      } else if (tab === 'history') {
        res = await fetchHistory(ctrl.signal);
      } else if (tab === 'playlists') {
        if (opts.playlistId) {
          res = opts.isActiveQueue
            ? await fetchActiveQueue(info.videoId, opts.playlistId, ctrl.signal)
            : await fetchPlaylistItems(opts.playlistId, ctrl.signal);
          if (ctrl.signal.aborted) return;
          browse.heading = res.title || opts.playlistTitle || 'Playlist';
        } else {
          res = await fetchPlaylistsHub(info.listId, ctrl.signal);
        }
      }
      if (ctrl.signal.aborted) return;
      browse.items = res?.items || [];
      browse.continuation = res?.continuation || '';
      browse.notice = res?.notice || '';
    } catch (e) {
      if (ctrl.signal.aborted) return;
      browse.error = e.message || 'Could not load feed.';
    } finally {
      if (!ctrl.signal.aborted) {
        browse.loading = false;
        browse.version++;
      }
    }
  }

  async function loadMoreBrowse() {
    if (!browse.continuation || browse.loading) return;
    const ctrl = browseController || new AbortController();
    browse.loading = true; browse.version++;
    try {
      const res = await fetchContinuation(browse.continuation, ctrl.signal, {
        fallbackAuthor: browse.tab === 'author' ? browse.authorLabel : '',
        fallbackChannelId: browse.tab === 'author' ? browse.channelId : ''
      });
      if (ctrl.signal.aborted) return;
      const seen = new Set(browse.items.map(i => i.kind === 'playlist' ? `pl:${i.playlistId}` : `v:${i.videoId}`));
      const extra = (res.items || []).filter(i => !seen.has(i.kind === 'playlist' ? `pl:${i.playlistId}` : `v:${i.videoId}`));
      browse.items = [...browse.items, ...extra];
      browse.continuation = res.continuation || '';
    } catch (e) {
      if (!ctrl.signal.aborted) browse.error = e.message || 'Could not load more items.';
    } finally {
      if (!ctrl.signal.aborted) { browse.loading = false; browse.version++; }
    }
  }

  function openBrowse(tab, opts = {}) {
    const info = getCurrentVideoInfo();
    if (info.channelId && !opts.channelId) {
      browse.channelId = info.channelId;
      browse.authorLabel = info.author || browse.authorLabel;
    }
    browse.open = true;
    const chosen = tab || (info.listId ? 'playlists' : browse.tab || 'subscriptions');
    loadBrowseTab(chosen, opts);
  }

  function navigateToVideo(videoId, playlistId = '') {
    if (!/^[\w-]{11}$/.test(videoId)) return;
    browse.open = false; browse.version++;
    const targetUrl = playlistId ? `/watch?v=${videoId}&list=${encodeURIComponent(playlistId)}` : `/watch?v=${videoId}`;
    intendedPlaying = true;
    // Dispatch YouTube's internal SPA navigation event on ytd-app so URL, watch history, and
    // player state update without a full document reload (keeping XRSession alive).
    const app = document.querySelector('ytd-app');
    if (app) {
      app.dispatchEvent(new CustomEvent('yt-navigate', {
        bubbles: true,
        composed: true,
        detail: {
          endpoint: {
            commandMetadata: { webCommandMetadata: { url: targetUrl, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 } },
            watchEndpoint: playlistId ? { videoId, playlistId } : { videoId }
          }
        }
      }));
      setTimeout(() => {
        if (id() !== videoId && player.session) {
          history.pushState({}, '', targetUrl);
          loadedVideoId = '';
          prepare(targetQuality);
        }
      }, 400);
    } else {
      history.pushState({}, '', targetUrl);
      loadedVideoId = '';
      prepare(targetQuality);
    }
  }

  function cinemaAspect(displayed, stereoMode) {
    const raw = displayed?.videoWidth && displayed?.videoHeight ? displayed.videoWidth / displayed.videoHeight : 16 / 9;
    if ((stereoMode === 2 || stereoMode === 4) && raw > 2.5) return raw / 2;
    if (stereoMode === 1 && raw < 1.1) return raw * 2;
    return raw;
  }
  async function specification(metadata, displayed) {
    if (mode === 'cinema' || mode === 'cinema-sbs' || mode === 'cinema-tb') {
      const stereoMode = mode === 'cinema-sbs' ? 2 : mode === 'cinema-tb' ? 1 : 0;
      const aspect = cinemaAspect(displayed, stereoMode);
      return {
        meshes: [cinemaScreen(aspect, cinemaScale)], stereoMode, pose: [0, 0, 0],
        cinema: true, aspect, layout: stereoMode ? '3D Cinema' : 'Virtual Cinema'
      };
    }
    if (mode !== 'auto') return { meshes: [sphere()], stereoMode: { sbs: 2, tb: 1, mono: 0 }[mode], pose: [0,0,0],
      layout: mode === 'mono' ? 'Monoscopic 180°' : 'Stereo 180°' };
    if (!metadata?.projection || metadata.projection.type === 'cinema') {
      const stereoMode = [0, 1, 2, 4].includes(metadata?.stereoMode) ? metadata.stereoMode : 0;
      const aspect = cinemaAspect(displayed, stereoMode);
      return {
        meshes: [cinemaScreen(aspect, cinemaScale)], stereoMode, pose: [0, 0, 0],
        cinema: true, aspect, layout: stereoMode ? '3D Cinema' : 'Virtual Cinema'
      };
    }
    const p = metadata.projection;
    if (p.type === 'cubemap') {
      return {
        meshes: [sphere([0, 0, 0, 0])], stereoMode: metadata.stereoMode ?? 0, pose: metadata.pose || [0, 0, 0],
        cubemapMode: p.eac ? 2 : 1, eac: !!p.eac, eacPadding: p.padding || 0, layout: layoutLabel(metadata)
      };
    }
    const meshes = p.type === 'mesh' ? await decodeMesh(p.payload) : p.type === 'equirectangular' ? [sphere(p.bounds)] : null;
    if (!meshes) throw new Error('This projection is not supported.');
    if (metadata.stereoMode === 3 && meshes.length !== 2) throw new Error('Custom stereo requires two eye meshes.');
    return { meshes, stereoMode: metadata.stereoMode ?? 0, pose: metadata.pose || [0,0,0], layout: layoutLabel(metadata) };
  }
  async function prepare(height = targetQuality, preview = false) {
    if (!video) return;
    const token = ++generation, original = video;
    const targetVideoId = id();
    syncBackToOriginal();
    loadController?.abort(); stereo?.dispose(); stereo = null; spec = null;
    player.setSource(null);
    const controller = loadController = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('Preparing video timed out. Try again.')), 30000);
    const tlInit = timeline(original);
    const isDirectLive = tlInit.isLive && !(source?.metadata?.projection && [0,1,2,3,4].includes(source.metadata.stereoMode));
    requestedQuality = height; busy = true; error = ''; status = isDirectLive ? 'Loading live stream…' : `Loading ${height}p…`; quality = 0;
    // Do not pause YouTube's manifestless live <video> directly during entry; pausing/resuming
    // the raw element desyncs YouTube's live MSE controller and can stall playback.
    if (!isDirectLive) original.pause();
    update();
    let candidate;
    try {
      let metadata, result;
      const observedVR = source?.metadata?.projection && [0,1,2,3,4].includes(source.metadata.stereoMode);
      if (isDirectLive || mode !== 'auto' || (observedVR && !targetVideoId) || !targetVideoId) {
        metadata = source?.metadata || { container: 'Cinema', stereoMode: 0, projection: { type: 'cinema' }, pose: [0, 0, 0] };
        qualities = mode === 'auto' && observedVR ? [original.videoHeight].filter(h => h >= MIN_VR_HEIGHT) : [];
        if (!qualities.length) syncPlayerQualities();
        await waitForFrame(original, controller.signal);
      } else {
        result = await resolver.resolve(targetVideoId, height, controller.signal, formats => {
          if (token !== generation) return;
          qualities = formats.qualities; update();
        });
        controller.signal.throwIfAborted();
        if (result.cinemaDirect) {
          metadata = observedVR ? source.metadata : result.metadata;
          qualities = observedVR ? [original.videoHeight].filter(h => h >= MIN_VR_HEIGHT) : [];
          if (!qualities.length) syncPlayerQualities();
          await waitForFrame(original, controller.signal);
        } else {
          playerQualityMap = new Map();
          candidate = new LinkedVideo(original, result, e => mediaError(e, controller, token), controller.signal);
          await candidate.prepare(controller.signal);
          metadata = result.metadata;
        }
      }
      const displayed = candidate?.video || original;
      const nextSpec = await specification(metadata, displayed);
      controller.signal.throwIfAborted();
      if (token !== generation || original !== video) return;
      stereo = candidate; spec = nextSpec; loadedVideoId = targetVideoId;
      quality = stereo ? (result?.format?.height || displayed.videoHeight)
        : parseCurrentPlayerQuality(document.getElementById('movie_player'), displayed.videoHeight);
      if (preview && !player.session) player.preview(displayed, spec, ui.previewParent);
      else player.setSource(displayed, spec);
      busy = false; started = true; status = preview && !player.session ? 'Eye preview: left eye on the left, right eye on the right.' : `Playing ${quality}p`;
      remember(); update();
      if (intendedPlaying) {
        if (stereo?.unified) await stereo.video.play();
        else { await original.play(); stereo?.sync(); }
      }
    } catch (e) {
      if (token !== generation) return;
      resolver.clear();
      candidate?.dispose(); stereo = null; player.setSource(null);
      busy = false; error = controller.signal.reason?.message || e.message; status = error;
      original.pause(); update();
    } finally {
      clearTimeout(timeout);
      if (token !== generation) candidate?.dispose();
    }
  }
  async function enter() {
    if (!video) return;
    if (player.pending) {
      ++entryGeneration; player.cancelEntry(); status = ''; error = ''; update(); return;
    }
    if (player.session) { exit(); return; }
    const token = ++entryGeneration, preview = player.mode === 'preview';
    const current = activeVideo();
    restorePlaying = !current.paused;
    intendedPlaying = preview ? !current.paused : true;
    error = ''; status = 'Opening VR…';
    const entry = player.enter(); update();
    try {
      if (!await entry || token !== entryGeneration) return;
      suppressAutonav(true);
      update();
      if (preview && spec && (!stereo || !stereo.disposed)) {
        player.setSource(stereo?.video || video, spec); started = true; loadedVideoId = id();
        status = `Playing ${quality}p`; remember(); update();
      } else await prepare();
    } catch (e) {
      if (token !== entryGeneration) return;
      error = e.message || 'VR permission was not granted.'; status = error; update();
    }
  }
  function preview() {
    if (!video || player.session || player.pending) return;
    if (player.mode === 'preview' || busy) { exit(); return; }
    restorePlaying = !video.paused; intendedPlaying = restorePlaying; started = false;
    prepare(targetQuality, true);
  }
  async function seek(time) {
    const active = activeVideo();
    const tl = timeline(active);
    if (!active || busy || error || !tl.seekable) return;
    const token = generation, original = video;
    const controller = loadController;
    const playing = !active.paused;
    intendedPlaying = playing; busy = true; status = 'Seeking…'; active.pause(); update();
    const seekController = new AbortController();
    const cancel = () => seekController.abort(controller?.signal.reason);
    controller?.signal.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(() => seekController.abort(new Error('Seeking timed out. Try again.')), 30000);
    try {
      const clamped = seekTarget(time, 0, tl.seekEnd, tl.seekStart);
      if (stereo?.unified) {
        stereo.video.currentTime = clamped;
        stereo.stream.pump();
        await waitForFrame(stereo.video, seekController.signal);
        if (token !== generation) return;
        busy = false; status = `Playing ${quality}p`; update();
        if (playing) await stereo.video.play();
      } else {
        const mp = document.getElementById('movie_player');
        if (!stereo && tl.isLive && typeof mp?.seekTo === 'function') {
          mp.seekTo(clamped, true);
        } else {
          original.currentTime = clamped;
        }
        if (stereo) { stereo.video.currentTime = Math.min(original.currentTime, stereo.video.duration - .01); stereo.stream.pump(); }
        await Promise.all([waitForFrame(original, seekController.signal), ...(stereo ? [waitForFrame(stereo.video, seekController.signal)] : [])]);
        if (token !== generation) return;
        busy = false; status = `Playing ${quality}p`; update();
        if (playing) {
          if (!stereo && tl.isLive && typeof mp?.playVideo === 'function') mp.playVideo();
          else { await original.play(); stereo?.sync(); }
        }
      }
    } catch (e) {
      if (token === generation) { busy = false; error = e.message; status = error; update(); }
    } finally { clearTimeout(timeout); controller?.signal.removeEventListener('abort', cancel); }
  }
  function action(name, value) {
    if (name === 'exit') return exit();
    if (name === 'browse') { openBrowse(); return; }
    if (name === 'browse-author') {
      const info = getCurrentVideoInfo();
      openBrowse('author', { channelId: info.channelId, authorLabel: info.author });
      return;
    }
    if (name === 'browse-close') { browse.open = false; browse.version++; return; }
    if (name === 'browse-tab') { loadBrowseTab(value); return; }
    if (name === 'browse-subtab') { loadBrowseTab('author', { channelId: browse.channelId, authorLabel: browse.authorLabel, params: value }); return; }
    if (name === 'playlist-back') { loadBrowseTab('playlists'); return; }
    if (name === 'browse-refresh') {
      loadBrowseTab(browse.tab, { channelId: browse.channelId, authorLabel: browse.authorLabel, playlistId: browse.activePlaylistId });
      return;
    }
    if (name === 'browse-prev') {
      if (browse.page > 0) { browse.page--; browse.version++; }
      return;
    }
    if (name === 'browse-next') {
      const totalPages = Math.max(1, Math.ceil(browse.items.length / BROWSE_PAGE_SIZE));
      if (browse.page + 1 < totalPages) {
        browse.page++; browse.version++;
      } else if (browse.continuation && !browse.loading) {
        loadMoreBrowse().then(() => {
          const nextTotal = Math.max(1, Math.ceil(browse.items.length / BROWSE_PAGE_SIZE));
          if (browse.page + 1 < nextTotal) { browse.page++; browse.version++; }
        });
      }
      return;
    }
    if (name === 'browse-card') {
      const item = browse.items[value];
      if (!item) return;
      if (item.kind === 'playlist') {
        const info = getCurrentVideoInfo();
        loadBrowseTab('playlists', {
          playlistId: item.playlistId,
          playlistTitle: item.title,
          isActiveQueue: item.playlistId === info.listId && item.author === 'Active Queue'
        });
      } else if (item.videoId) {
        navigateToVideo(item.videoId, item.playlistId || browse.activePlaylistId);
      }
      return;
    }
    if (name === 'browse-card-author') {
      const item = browse.items[value];
      if (item?.channelId) loadBrowseTab('author', { channelId: item.channelId, authorLabel: item.author });
      return;
    }
    if (name === 'quality') {
      if (value === quality && !busy && !error) return;
      if (player.session && qualities.includes(value)) {
        if (!stereo && playerQualityMap.has(value)) {
          const level = playerQualityMap.get(value);
          const mp = document.getElementById('movie_player');
          try {
            mp?.setPlaybackQualityRange?.(level, level);
            mp?.setPlaybackQuality?.(level);
            requestedQuality = value; quality = value; status = `Playing ${value}p`;
            remember(); update();
          } catch {}
          return;
        }
        if (!busy && !error) intendedPlaying = !activeVideo().paused;
        prepare(value);
      }
      return;
    }
    if (name === 'retry') return prepare(requestedQuality, !player.session);
    const active = activeVideo();
    if (name === 'mute' && active) {
      const next = !active.muted;
      active.muted = next;
      if (video && video !== active) video.muted = next;
      update(); return;
    }
    if (name === 'volume' && active) {
      const next = Math.max(0, Math.min(1, Math.round(((active.muted ? 0 : active.volume) + value) * 100) / 100));
      active.volume = next; active.muted = next === 0;
      if (video && video !== active) { video.volume = next; video.muted = next === 0; }
      update(); return;
    }
    if (name === 'speed' && active) {
      const rate = Math.max(0.25, Math.min(4, Number(value) || 1));
      active.playbackRate = rate;
      if (video && video !== active) video.playbackRate = rate;
      update(); return;
    }
    if (name === 'zoom' && spec?.cinema) {
      cinemaScale = Math.max(0.5, Math.min(2.0, Math.round((cinemaScale + value) * 100) / 100));
      try { localStorage.setItem(CINEMA_SCALE_KEY, String(cinemaScale)); } catch {}
      spec = { ...spec, meshes: [cinemaScreen(spec.aspect, cinemaScale)] };
      player.setSource(stereo?.video || video, spec);
      update(); return;
    }
    if (name === 'caption') {
      const gen = ++captionGen;
      const mp = document.getElementById('movie_player');
      if (!value || value === 'off') {
        captionTrackId = ''; captionCues = [];
        try { mp?.setOption?.('captions', 'track', {}); } catch {}
        update(); return;
      }
      const track = captionTracks.find(t => t.id === value);
      if (!track) return;
      captionTrackId = track.id;
      const cached = lookupCachedCaptions(id(), track);
      captionCues = cached || [];
      update();
      try {
        mp?.loadModule?.('captions');
        const applyMpTrack = (retrigger = false) => {
          const mpTrack = matchPlayerCaptionTrack(mp, track);
          if (!mpTrack) return;
          const cur = mp?.getOption?.('captions', 'track');
          if (retrigger && cur?.languageCode === mpTrack.languageCode && (cur?.kind || '') === (mpTrack.kind || '')) {
            mp?.setOption?.('captions', 'track', {});
          }
          mp?.setOption?.('captions', 'track', mpTrack);
        };
        applyMpTrack(!cached);
        if (!cached) {
          setTimeout(() => {
            if (gen !== captionGen || captionTrackId !== track.id || captionCues.length) return;
            try { applyMpTrack(true); } catch {}
          }, 700);
        }
      } catch {}
      if (!cached) {
        fetchCaptionTrack(track).then(cues => {
          if (gen !== captionGen || captionTrackId !== track.id) return;
          if (cues.length) captionCues = cues;
        }).catch(() => {});
      }
      return;
    }
    if (name === 'projection') {
      if (!value || value === mode || busy) return;
      mode = value;
      if (ui?.mode) ui.mode.value = mode;
      if (player.mode) {
        intendedPlaying = !activeVideo()?.paused;
        prepare(targetQuality, player.mode === 'preview');
      }
      update(); return;
    }
    if (name === 'spatial-audio') {
      const active = activeVideo();
      if (spec?.cinema || !active) return;
      spatialAudio = !spatialAudio;
      if (spatialAudio) {
        const mp = document.getElementById('movie_player');
        const useNativeSpherical = !stereo?.unified && typeof mp?.setSphericalProperties === 'function';
        if (!useNativeSpherical && spatialRig.supported) {
          if (!spatialRig.setEnabled(true, active)) spatialAudio = false;
        }
      } else {
        resetSpatialAudio();
      }
      update(); return;
    }
    if (busy || error || !active) return;
    if (name === 'toggle') {
      intendedPlaying = active.paused;
      const mp = document.getElementById('movie_player');
      if (!stereo && timeline(active).isLive && typeof mp?.playVideo === 'function' && typeof mp?.pauseVideo === 'function') {
        if (intendedPlaying) mp.playVideo(); else mp.pauseVideo();
      } else if (intendedPlaying) active.play().catch(e => { error = e.message; status = error; update(); });
      else active.pause();
    } else if (name === 'live-edge') {
      const tl = timeline(active);
      if (tl.seekable) seek(Math.max(tl.seekStart, tl.seekEnd - 1));
    } else if (name === 'seek') seek(value);
    else if (name === 'skip' || name === 'back' || name === 'forward') {
      const tl = timeline(active);
      if (tl.seekable) seek(seekTarget(active.currentTime, name === 'back' ? -10 : name === 'forward' ? 10 : value, tl.seekEnd, tl.seekStart));
    }
    update();
  }
  function bindVideo(next) {
    removeVideoListeners(); video = next;
    if (video) {
      const original = video;
      const changed = () => {
        if (!busy && !error && !stereo?.holding && !stereo?.unified) intendedPlaying = !original.paused;
        update();
      };
      const onResize = () => {
        if (!stereo && player.session && original.videoHeight > 0) {
          quality = parseCurrentPlayerQuality(document.getElementById('movie_player'), original.videoHeight);
          if (spec?.cinema) {
            const aspect = cinemaAspect(original, spec.stereoMode);
            if (Math.abs(aspect - spec.aspect) > 0.02) {
              spec = { ...spec, aspect, meshes: [cinemaScreen(aspect, cinemaScale)] };
              player.setSource(original, spec);
            }
          }
          syncPlayerQualities();
          update();
        }
      };
      original.addEventListener('play', changed); original.addEventListener('pause', changed); original.addEventListener('resize', onResize);
      removeVideoListeners = () => {
        original.removeEventListener('play', changed); original.removeEventListener('pause', changed); original.removeEventListener('resize', onResize);
      };
    }
  }
  function refresh() {
    const next = document.querySelector('video.html5-main-video') || document.querySelector('video:not([data-youtube-webxr-stereo])');
    if (next !== video) {
      if (player.session) {
        clearMediaOnly(id() ? 'Loading video…' : 'Select a video in Browse or on the YouTube tab.');
        loadedVideoId = '';
        bindVideo(next);
      } else {
        navigating = true; exit(); navigating = false;
        bindVideo(next);
      }
    }
    source = lookup(video); attach();
    // If VR session is active and the 2D tab or in-VR browse navigated to a new watch video, load it seamlessly!
    const currentId = id();
    if (player.session && !busy && currentId && currentId !== loadedVideoId && video) {
      loadedVideoId = currentId;
      intendedPlaying = true;
      suppressAutonav(true);
      prepare(targetQuality);
      return;
    }
    update();
  }
  function diagnostics() {
    return JSON.stringify({ extensionVersion: version, videoId: id(), webxr: { available: !!navigator.xr, immersiveVR: xrSupported },
      video: video ? { width: video.videoWidth, height: video.videoHeight, readyState: video.readyState, mediaSourceObserved: !!source } : null,
      selectedMode: mode, state: { busy, status, error, actualResolution: quality, availableResolutions: qualities, cinema: !!spec?.cinema, layout: spec?.layout || '' },
      stereoStream: stereo ? { itag: stereo.result.format.itag, width: stereo.video.videoWidth, height: stereo.video.videoHeight,
        playbackMode: stereo.unified ? 'unified-mse' : 'linked-video', hasAudio: !!stereo.stream.hasAudio,
        stereoMode: stereo.result.metadata.stereoMode, projection: stereo.result.metadata.projection.type, meshCount: spec?.meshes.length,
        synchronizationDriftSeconds: stereo.unified ? 0 : stereo.video.currentTime - video.currentTime } : null }, null, 2);
  }
  function update() {
    if (!ui) return;
    ui.entry.textContent = player.pending ? 'Cancel VR' : player.session ? 'Exit VR' : 'Enter VR';
    ui.entry.disabled = !video || (!xrSupported && !player.session && !player.pending);
    ui.entry.title = xrSupported ? 'Open the VR player' : 'This browser cannot enter VR. Eye preview is available in VR details.';
    ui.support.textContent = xrSupported ? '' : 'Immersive VR is unavailable in this browser. Eye preview is available below.';
    ui.support.hidden = xrSupported;
    ui.row.hidden = !player.session;
    ui.details.hidden = !detailsOpen;
    ui.message.textContent = status;
    ui.message.hidden = !status || (!error && !busy);
    ui.host.hidden = !player.session && !detailsOpen && !error && !player.pending;
    ui.quality.disabled = !qualities.length;
    const options = qualities.map(h => `${h}:${h}p`);
    const selected = quality || (busy || error ? -1 : 0);
    if (!quality) options.unshift(`${selected}:${busy ? status : error ? `Requested: ${requestedQuality}p` : 'Choose resolution'}`);
    const signature = JSON.stringify(options);
    if (ui.quality.dataset.options !== signature) {
      ui.quality.replaceChildren(...options.map(text => { const [value, ...label] = text.split(':'); const o = document.createElement('option'); o.value = value; o.textContent = label.join(':'); o.disabled = Number(value) <= 0; return o; }));
      ui.quality.dataset.options = signature;
    }
    ui.quality.value = String(selected);
    ui.preview.textContent = player.mode === 'preview' || (busy && !player.session) ? 'Close preview' : 'Eye preview';
    ui.preview.disabled = !!player.session || player.pending || !video;
    ui.mode.disabled = busy || player.pending;
    if (!ui.report.hidden && performance.now() - lastDiagnosticsAt >= 500) {
      ui.report.value = diagnostics(); lastDiagnosticsAt = performance.now();
    }
  }
  function toggleDetails() {
    const opening = !detailsOpen;
    const settings = ui.entryGroup.closest('#movie_player, .html5-video-player')?.querySelector('.ytp-settings-button');
    if (opening && settings?.getAttribute('aria-expanded') === 'true') settings.click();
    detailsOpen = opening; update();
  }
  function attach() {
    if (!ui) return;
    const root = video?.closest('#movie_player, .html5-video-player') || document.getElementById('movie_player');
    const controls = root?.querySelector('.ytp-right-controls');
    if (!root || !controls) { ui.entryGroup.remove(); ui.host.remove(); return; }
    if (ui.entryGroup.parentNode !== controls) controls.insertBefore(ui.entryGroup, controls.querySelector(':scope > .ytp-fullscreen-button'));
    if (ui.host.parentNode !== root) root.append(ui.host);
    const bounds = root.getBoundingClientRect();
    ui.host.style.setProperty('--player-width', `${bounds.width}px`);
    ui.host.style.setProperty('--player-height', `${bounds.height}px`);
    if (detailsOpen && root.querySelector('.ytp-settings-button')?.getAttribute('aria-expanded') === 'true') { detailsOpen = false; update(); }
  }
  function mount() {
    const entryGroup = document.createElement('span'); entryGroup.className = 'youtube-webxr-entry';
    entryGroup.style.cssText = 'display:inline-flex;vertical-align:top;height:100%;align-items:center';
    const entry = document.createElement('button'); entry.className = 'ytp-button'; entry.textContent = 'Enter VR';
    entry.style.cssText = 'width:auto;padding:0 10px;font:600 13px sans-serif;color:white'; entry.addEventListener('click', enter);
    const more = document.createElement('button'); more.className = 'ytp-button'; more.textContent = '▾'; more.setAttribute('aria-label', 'VR details');
    more.style.cssText = 'width:28px;color:white'; more.addEventListener('click', toggleDetails);
    entryGroup.append(entry, more);
    const host = document.createElement('div'); host.id = 'youtube-webxr';
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style'); style.textContent = `
      :host { position:absolute;right:16px;bottom:65px;z-index:70;max-width:calc(100% - 32px);color:${colors.text};font:14px/1.5 ${fontStack};text-align:left; }
      :host([hidden]),[hidden] {display:none!important} * {box-sizing:border-box}
      button,select {font:inherit;color:inherit;border:1px solid ${colors.line};border-radius:18px;padding:8px 12px;background:${colors.raised};cursor:pointer}
      button:hover,select:hover {background:${colors.hover}} button:disabled,select:disabled {color:${colors.dim};cursor:default}
      button:focus-visible,select:focus-visible {outline:2px solid ${colors.text};outline-offset:2px}
      .row {display:flex;align-items:center;gap:8px;background:rgba(28,28,28,.95);padding:8px;border:1px solid ${colors.line};border-radius:12px}
      .row select {min-width:0;flex:1} .row button,.row span {flex-shrink:0}
      .details {width:min(400px,calc(var(--player-width,100vw) - 32px));max-height:min(65vh,calc(var(--player-height,100vh) - 80px));overflow:auto;background:rgba(28,28,28,.97);border:1px solid ${colors.line};padding:16px;border-radius:12px;margin-top:6px}
      .message {max-width:400px;padding:8px;background:${colors.surface};color:${colors.warn};border-radius:12px;margin:4px 0} label {display:block;margin:10px 0} label select {display:block;width:100%}
      textarea {width:100%;height:170px;background:${colors.surface};color:${colors.text};font:11px monospace} canvas {width:100%;height:auto} p {margin:10px 0}
    `; root.append(style);
    const make = (tag, text, parent, className) => { const e = document.createElement(tag); if (text) e.textContent = text; if (className) e.className = className; parent.append(e); return e; };
    const row = make('div', '', root, 'row'); row.hidden = true;
    make('span', 'VR source', row);
    const qualitySelect = make('select', '', row); qualitySelect.setAttribute('aria-label', 'VR source resolution');
    qualitySelect.addEventListener('change', () => action('quality', Number(qualitySelect.value)));
    make('button', 'Details', row).addEventListener('click', toggleDetails);
    const message = make('p', '', root, 'message'); message.setAttribute('aria-live', 'polite');
    const details = make('section', '', root, 'details'); details.setAttribute('aria-label', 'VR details'); details.hidden = true;
    make('button', 'Close details', details).addEventListener('click', () => { detailsOpen = false; update(); more.focus(); });
    const support = make('p', '', details); support.setAttribute('role', 'status');
    const previewButton = make('button', 'Eye preview', details); previewButton.addEventListener('click', preview);
    const label = make('label', 'Projection', details), select = make('select', '', label);
    for (const [value, text] of [
      ['auto', 'Automatic'],
      ['cinema', 'Virtual Cinema — 2D'],
      ['cinema-sbs', 'Virtual Cinema — 3D left-right'],
      ['cinema-tb', 'Virtual Cinema — 3D top-bottom'],
      ['sbs', 'Manual — VR180 left-right'],
      ['tb', 'Manual — VR180 top-bottom'],
      ['mono', 'Manual — 180° monoscopic']
    ]) {
      const option = make('option', text, select); option.value = value;
    }
    select.addEventListener('change', () => { mode = select.value; if (player.mode) { intendedPlaying = !activeVideo().paused; prepare(targetQuality, player.mode === 'preview'); } });
    make('p', 'In VR: point and trigger to use controls. Open Channel or Browse for Author, Subscriptions, History, and Playlists. Left stick: seek ±10s / volume. Right stick: turn 30° / cinema zoom. Squeeze to recenter (supports reclining & lying down).', details);
    const inspect = make('button', 'Show diagnostics', details);
    const report = make('textarea', '', details); report.readOnly = true; report.hidden = true; report.setAttribute('aria-label', 'Playback diagnostics');
    inspect.addEventListener('click', () => { report.hidden = !report.hidden; lastDiagnosticsAt = -Infinity; update(); });
    const previewParent = make('div', '', details);
    root.addEventListener('keydown', e => { if (e.key === 'Escape') { detailsOpen = false; update(); more.focus(); e.stopPropagation(); } });
    ui = { entryGroup, entry, host, row, details, support, message, quality: qualitySelect, preview: previewButton, mode: select, report, previewParent };
    document.addEventListener('click', event => {
      if (detailsOpen && event.target.closest?.('.ytp-settings-button') && ui.entryGroup.parentNode?.contains(event.target)) { detailsOpen = false; update(); }
    }, true);
    refresh();
    const checkXR = () => navigator.xr?.isSessionSupported('immersive-vr')
      .then(supported => { if (supported !== xrSupported) { xrSupported = supported; update(); } }).catch(() => {});
    checkXR();
    navigator.xr?.addEventListener('devicechange', checkXR);
    setInterval(() => { if (!xrSupported) checkXR(); }, 2000);
    new MutationObserver(() => {
      if (!attachTimer) attachTimer = setTimeout(() => { attachTimer = 0; attach(); }, 100);
    }).observe(document.body, { childList: true, subtree: true });
    setInterval(refresh, 500);
  }
  document.addEventListener('yt-navigate-start', () => {
    mode = 'auto'; detailsOpen = false;
    if (ui) ui.mode.value = mode;
    if (player.session) {
      // Keep the XRSession alive across 2D-tab and in-VR navigations (prevents SteamVR re-entry crash).
      navigating = true;
      clearMediaOnly('Loading next video…');
      loadedVideoId = '';
      navigating = false;
    } else {
      navigating = true; exit(); navigating = false; qualities = [];
    }
  });
  document.addEventListener('yt-navigate-finish', refresh);
  window.addEventListener('pagehide', () => { navigating = true; exit(); });
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount, { once: true });
}
