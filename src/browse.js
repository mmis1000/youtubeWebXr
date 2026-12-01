// Authenticated InnerTube client and dual-schema parser for Author, Subscriptions, History, and Playlist views.

export function parseCookie(cookieString, name) {
  if (!cookieString) return '';
  for (const part of cookieString.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return '';
}

async function sha1Hex(text) {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-1', data);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export async function buildAuthHeader(origin, cookieString, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!origin || !cookieString || !globalThis.crypto?.subtle) return '';
  const schemes = [
    ['SAPISIDHASH', parseCookie(cookieString, 'SAPISID') || parseCookie(cookieString, '__Secure-3PAPISID')],
    ['SAPISID1PHASH', parseCookie(cookieString, '__Secure-1PAPISID')],
    ['SAPISID3PHASH', parseCookie(cookieString, '__Secure-3PAPISID')]
  ];
  const parts = [];
  for (const [scheme, sid] of schemes) {
    if (!sid) continue;
    const digest = await sha1Hex(`${nowSeconds} ${sid} ${origin}`);
    parts.push(`${scheme} ${nowSeconds}_${digest}`);
  }
  return parts.join(' ');
}

export function isSignedIn(cookieString = typeof document !== 'undefined' ? document.cookie : '') {
  return Boolean(parseCookie(cookieString, 'SAPISID')
    || parseCookie(cookieString, '__Secure-3PAPISID')
    || parseCookie(cookieString, '__Secure-1PAPISID'));
}

export async function innerTubeRequest(endpoint, body, options = {}) {
  const {
    signal,
    fetchFn = fetch,
    ytcfg = typeof window !== 'undefined' ? window.ytcfg : null,
    origin = typeof location !== 'undefined' ? location.origin : 'https://www.youtube.com',
    cookieString = typeof document !== 'undefined' ? document.cookie : ''
  } = options;
  const context = ytcfg?.get?.('INNERTUBE_CONTEXT') || {
    client: {
      clientName: 'WEB',
      clientVersion: ytcfg?.get?.('INNERTUBE_CONTEXT_CLIENT_VERSION') || '2.20261101.00.00',
      hl: 'en', gl: 'US'
    }
  };
  const headers = { 'Content-Type': 'application/json' };
  const clientName = ytcfg?.get?.('INNERTUBE_CONTEXT_CLIENT_NAME');
  const clientVersion = ytcfg?.get?.('INNERTUBE_CONTEXT_CLIENT_VERSION') || context?.client?.clientVersion;
  if (clientName != null) headers['X-YouTube-Client-Name'] = String(clientName);
  if (clientVersion) headers['X-YouTube-Client-Version'] = String(clientVersion);
  const visitor = ytcfg?.get?.('VISITOR_DATA');
  if (visitor) headers['X-Goog-Visitor-Id'] = visitor;
  const authUser = ytcfg?.get?.('SESSION_INDEX');
  if (authUser !== undefined && authUser !== null && authUser !== '') headers['X-Goog-AuthUser'] = String(authUser);
  const pageId = ytcfg?.get?.('DELEGATED_SESSION_ID');
  if (pageId) headers['X-Goog-PageId'] = String(pageId);
  const auth = await buildAuthHeader(origin, cookieString);
  if (auth) headers.Authorization = auth;
  headers['X-Origin'] = origin;

  const response = await fetchFn(`/youtubei/v1/${endpoint}?prettyPrint=false`, {
    method: 'POST',
    credentials: 'same-origin',
    signal,
    headers,
    body: JSON.stringify({ context, ...body })
  });
  if (!response.ok) throw new Error(`YouTube ${endpoint} failed (${response.status}).`);
  return response.json();
}

function readText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node.simpleText === 'string') return node.simpleText;
  if (typeof node.content === 'string') return node.content;
  if (Array.isArray(node.runs)) return node.runs.map(r => r.text || '').join('');
  return '';
}

function pickThumbnail(thumbnails, videoId = '') {
  if (Array.isArray(thumbnails) && thumbnails.length) {
    const sorted = [...thumbnails].filter(t => t?.url).sort((a, b) => (a.width || 0) - (b.width || 0));
    const mid = sorted.find(t => (t.width || 0) >= 320) || sorted.at(-1);
    if (mid?.url) return mid.url.startsWith('//') ? `https:${mid.url}` : mid.url;
  }
  return videoId ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` : '';
}

export function formatUpcomingDate(epochSec) {
  const sec = Number(epochSec);
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const d = new Date(sec * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseClassicVideo(v, fallbackAuthor = '', fallbackChannelId = '') {
  if (!v?.videoId || !/^[\w-]{11}$/.test(v.videoId)) return null;
  const ownerRuns = v.ownerText?.runs || v.shortBylineText?.runs || v.longBylineText?.runs || [];
  const author = readText(v.ownerText) || readText(v.shortBylineText) || readText(v.longBylineText) || fallbackAuthor;
  const channelId = ownerRuns.find(r => r?.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC'))?.navigationEndpoint?.browseEndpoint?.browseId
    || v.channelId || fallbackChannelId;
  const timeOverlay = v.thumbnailOverlays?.find(o => o.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer;
  const duration = readText(v.lengthText) || readText(timeOverlay?.text);
  const upcomingStart = Number(v.upcomingEventData?.startTime) || 0;
  const isUpcoming = upcomingStart > 0
    || timeOverlay?.style === 'UPCOMING'
    || Boolean(v.badges?.some(b => b.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_UPCOMING'));
  const isLive = !isUpcoming && (
    timeOverlay?.style === 'LIVE'
    || Boolean(v.badges?.some(b =>
      b.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_LIVE_NOW'
      || b.metadataBadgeRenderer?.icon?.iconType === 'LIVE'
      || /\blive\b|直播中|ライブ/i.test(readText(b.metadataBadgeRenderer?.label))))
    || /\blive\b|直播中|ライブ/i.test(duration)
  );
  const upcomingDate = isUpcoming ? formatUpcomingDate(upcomingStart) : '';
  const upcomingLabel = isUpcoming ? (upcomingDate ? `LIVE ${upcomingDate}` : 'UPCOMING') : '';
  const resume = v.thumbnailOverlays?.find(o => o.thumbnailOverlayResumePlaybackRenderer)
    ?.thumbnailOverlayResumePlaybackRenderer?.percentDurationWatched || 0;
  const metaParts = [readText(v.shortViewCountText) || readText(v.viewCountText), readText(v.publishedTimeText)].filter(Boolean);
  return {
    kind: 'video',
    videoId: v.videoId,
    playlistId: v.navigationEndpoint?.watchEndpoint?.playlistId || '',
    title: readText(v.title) || 'Untitled video',
    author,
    channelId,
    thumbnail: pickThumbnail(v.thumbnail?.thumbnails, v.videoId),
    duration: isLive ? 'LIVE' : isUpcoming ? upcomingLabel : duration,
    isLive,
    isUpcoming,
    upcomingStart,
    resumePercent: Math.max(0, Math.min(100, Number(resume) || 0)),
    meta: metaParts.join(' · ')
  };
}

function parseClassicPlaylist(p, fallbackAuthor = '', fallbackChannelId = '') {
  const playlistId = p?.playlistId || p?.navigationEndpoint?.browseEndpoint?.browseId?.replace(/^VL/, '');
  if (!playlistId) return null;
  const thumbList = p.thumbnails?.[0]?.thumbnails || p.thumbnail?.thumbnails || [];
  const count = readText(p.videoCountText) || (p.videoCount != null ? `${p.videoCount} videos` : '');
  const author = readText(p.shortBylineText) || readText(p.longBylineText) || fallbackAuthor;
  return {
    kind: 'playlist',
    playlistId,
    title: readText(p.title) || 'Playlist',
    author,
    channelId: fallbackChannelId,
    thumbnail: pickThumbnail(thumbList),
    duration: count || 'Playlist',
    isLive: false,
    resumePercent: 0,
    meta: author
  };
}

function parseLockup(lockup, fallbackAuthor = '', fallbackChannelId = '') {
  if (!lockup?.contentId) return null;
  const meta = lockup.metadata?.lockupMetadataViewModel;
  const title = readText(meta?.title) || 'Untitled';
  const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || [];
  const parts = rows.flatMap(r => (r.metadataParts || []).map(p => readText(p.text))).filter(Boolean);
  const author = parts[0] || fallbackAuthor;
  const browseCmd = meta?.image?.decoratedAvatarViewModel?.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint;
  const channelId = (browseCmd?.browseId?.startsWith('UC') ? browseCmd.browseId : '') || fallbackChannelId;
  const isPlaylist = lockup.contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST'
    || lockup.contentType === 'LOCKUP_CONTENT_TYPE_PODCAST'
    || Boolean(lockup.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint?.browseId?.startsWith('VL'));
  if (isPlaylist) {
    const playlistId = lockup.contentId.replace(/^VL/, '');
    const sources = lockup.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel?.image?.sources
      || lockup.contentImage?.thumbnailViewModel?.image?.sources || [];
    const overlays = lockup.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel?.overlays
      || lockup.contentImage?.thumbnailViewModel?.overlays || [];
    const badgeText = overlays.map(o => readText(o?.thumbnailOverlayBadgeViewModel?.thumbnailBadges?.[0]?.thumbnailBadgeViewModel?.text)).find(Boolean) || 'Playlist';
    return {
      kind: 'playlist',
      playlistId,
      title,
      author,
      channelId,
      thumbnail: pickThumbnail(sources),
      duration: badgeText,
      isLive: false,
      resumePercent: 0,
      meta: parts.slice(1).join(' · ')
    };
  }
  const videoId = lockup.contentId;
  if (!/^[\w-]{11}$/.test(videoId)) return null;
  const thumbVM = lockup.contentImage?.thumbnailViewModel;
  const overlays = thumbVM?.overlays || [];
  const badges = overlays.flatMap(o => o?.thumbnailOverlayBadgeViewModel?.thumbnailBadges || [])
    .map(b => b?.thumbnailBadgeViewModel).filter(Boolean);
  const duration = badges.map(b => readText(b.text)).find(Boolean) || '';
  const progress = overlays.find(o => o?.thumbnailBottomOverlayViewModel?.progressBar?.thumbnailOverlayProgressBarViewModel)
    ?.thumbnailBottomOverlayViewModel?.progressBar?.thumbnailOverlayProgressBarViewModel?.startPercent || 0;
  const upcomingStart = Number(lockup.upcomingEventData?.startTime) || 0;
  const scheduledPart = parts.slice(1).find(p => /scheduled|premieres|預定|公開予定|即將/i.test(p)) || '';
  const isUpcoming = upcomingStart > 0
    || badges.some(b => b.badgeStyle === 'THUMBNAIL_OVERLAY_BADGE_STYLE_UPCOMING')
    || /upcoming|首播|即將直播|公開予定/i.test(duration)
    || Boolean(scheduledPart);
  const isLive = !isUpcoming && (
    badges.some(b => b.badgeStyle === 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE' || b.icon?.sources?.some(s => s?.clientResource?.imageName === 'LIVE'))
    || /\blive\b|直播中|ライブ/i.test(duration)
  );
  const upcomingDate = isUpcoming ? formatUpcomingDate(upcomingStart) : '';
  const upcomingLabel = isUpcoming
    ? (upcomingDate ? `LIVE ${upcomingDate}` : (scheduledPart || 'UPCOMING'))
    : '';
  return {
    kind: 'video',
    videoId,
    playlistId: '',
    title,
    author,
    channelId,
    thumbnail: pickThumbnail(thumbVM?.image?.sources, videoId),
    duration: isLive ? 'LIVE' : isUpcoming ? upcomingLabel : duration,
    isLive,
    isUpcoming,
    upcomingStart,
    resumePercent: Math.max(0, Math.min(100, Number(progress) || 0)),
    meta: parts.slice(1).join(' · ')
  };
}

export function extractChannelTabs(data) {
  const tabs = data?.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
  const out = [];
  for (const t of tabs) {
    const tr = t?.tabRenderer;
    if (!tr?.title) continue;
    const params = tr.endpoint?.browseEndpoint?.params || '';
    const url = tr.endpoint?.commandMetadata?.webCommandMetadata?.url || '';
    const slugMatch = url.match(/\/(videos|streams|live|shorts|playlists)(?:[/?#]|$)/i);
    const title = tr.title.trim();
    const slug = slugMatch ? slugMatch[1].toLowerCase() : (/^(videos|live|shorts|playlists|streams)$/i.test(title) ? title.toLowerCase() : '');
    if (slug) out.push({ title, slug, params, selected: !!tr.selected });
  }
  return out;
}

export function extractChannelHeader(data) {
  const h = data?.header?.pageHeaderRenderer || data?.header?.c4TabbedHeaderRenderer;
  const title = readText(h?.pageTitle) || readText(h?.title)
    || readText(data?.metadata?.channelMetadataRenderer?.title) || '';
  const channelId = data?.metadata?.channelMetadataRenderer?.externalId
    || h?.channelId || '';
  return { title, channelId };
}

export function extractBrowseItems(data, options = {}) {
  const { fallbackAuthor = '', fallbackChannelId = '' } = options;
  const items = [], seen = new Set();
  let continuation = '';

  const push = item => {
    if (!item) return;
    const key = item.kind === 'playlist' ? `pl:${item.playlistId}` : `v:${item.videoId}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };

  function walk(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 28) return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, depth + 1);
      return;
    }
    if (node.videoRenderer) { push(parseClassicVideo(node.videoRenderer, fallbackAuthor, fallbackChannelId)); return; }
    if (node.gridVideoRenderer) { push(parseClassicVideo(node.gridVideoRenderer, fallbackAuthor, fallbackChannelId)); return; }
    if (node.compactVideoRenderer) { push(parseClassicVideo(node.compactVideoRenderer, fallbackAuthor, fallbackChannelId)); return; }
    if (node.playlistVideoRenderer) { push(parseClassicVideo(node.playlistVideoRenderer, fallbackAuthor, fallbackChannelId)); return; }
    if (node.playlistPanelVideoRenderer) { push(parseClassicVideo(node.playlistPanelVideoRenderer, fallbackAuthor, fallbackChannelId)); return; }
    if (node.playlistRenderer) { push(parseClassicPlaylist(node.playlistRenderer, fallbackAuthor, fallbackChannelId)); return; }
    if (node.gridPlaylistRenderer) { push(parseClassicPlaylist(node.gridPlaylistRenderer, fallbackAuthor, fallbackChannelId)); return; }
    if (node.lockupViewModel) { push(parseLockup(node.lockupViewModel, fallbackAuthor, fallbackChannelId)); return; }
    if (node.reelItemRenderer?.videoId) {
      push(parseClassicVideo({
        videoId: node.reelItemRenderer.videoId,
        title: node.reelItemRenderer.headline,
        thumbnail: node.reelItemRenderer.thumbnail,
        shortViewCountText: node.reelItemRenderer.viewCountText
      }, fallbackAuthor, fallbackChannelId));
      return;
    }
    if (node.continuationItemRenderer && !continuation) {
      const token = node.continuationItemRenderer.continuationEndpoint?.continuationCommand?.token;
      if (token) continuation = token;
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'responseContext' || key === 'trackingParams' || key === 'topbar') continue;
      if (value && typeof value === 'object') walk(value, depth + 1);
    }
  }

  walk(data?.contents || data?.onResponseReceivedActions || data?.onResponseReceivedEndpoints || data);
  return { items, continuation };
}

export function getCurrentVideoInfo() {
  const url = typeof location !== 'undefined' ? new URL(location.href) : null;
  const shortsMatch = url?.pathname?.match(/^\/shorts\/([\w-]{11})/);
  const videoId = url?.searchParams.get('v') || shortsMatch?.[1] || '';
  const listId = url?.searchParams.get('list') || '';
  const mp = typeof document !== 'undefined' ? document.getElementById('movie_player') : null;
  const pr = mp?.getPlayerResponse?.() || (typeof window !== 'undefined' ? window.ytInitialPlayerResponse : null);
  const vd = pr?.videoDetails;
  const matchesCurrent = !videoId || !vd?.videoId || vd.videoId === videoId;
  const data = mp?.getVideoData?.();
  const title = (matchesCurrent && vd?.title) || data?.title
    || (typeof document !== 'undefined' ? document.title.replace(/ - YouTube$/, '') : '');
  const author = (matchesCurrent && vd?.author) || data?.author || '';
  let channelId = (matchesCurrent && vd?.channelId) || '';
  if (!channelId && typeof document !== 'undefined') {
    const href = document.querySelector('ytd-video-owner-renderer a[href*="/channel/UC"]')?.getAttribute('href');
    const m = href?.match(/\/channel\/(UC[\w-]+)/);
    if (m) channelId = m[1];
  }
  return { videoId, listId, title, author, channelId };
}

export async function fetchAuthorView(channelId, params, signal, options = {}) {
  if (!channelId) throw new Error('No channel information is available for this video.');
  const body = params ? { browseId: channelId, params } : { browseId: channelId };
  let data = await innerTubeRequest('browse', body, { ...options, signal });
  const header = extractChannelHeader(data);
  let tabs = extractChannelTabs(data);
  // If we fetched the channel Home tab without params and there is a Videos tab, jump straight to Videos.
  if (!params && tabs.length) {
    const videosTab = tabs.find(t => t.slug === 'videos');
    if (videosTab && !videosTab.selected && videosTab.params) {
      data = await innerTubeRequest('browse', { browseId: channelId, params: videosTab.params }, { ...options, signal });
      tabs = extractChannelTabs(data);
    }
  }
  const { items, continuation } = extractBrowseItems(data, {
    fallbackAuthor: header.title,
    fallbackChannelId: header.channelId || channelId
  });
  return { title: header.title || 'Channel', channelId: header.channelId || channelId, tabs, items, continuation };
}

export async function fetchSubscriptions(signal, options = {}) {
  if (!isSignedIn(options.cookieString)) {
    return { items: [], continuation: '', notice: 'Sign in to YouTube in Chromium to view Subscriptions.' };
  }
  const data = await innerTubeRequest('browse', { browseId: 'FEsubscriptions' }, { ...options, signal });
  return extractBrowseItems(data);
}

export async function fetchHistory(signal, options = {}) {
  if (!isSignedIn(options.cookieString)) {
    return { items: [], continuation: '', notice: 'Sign in to YouTube in Chromium to view History.' };
  }
  const data = await innerTubeRequest('browse', { browseId: 'FEhistory' }, { ...options, signal });
  return extractBrowseItems(data);
}

export async function fetchPlaylistItems(playlistId, signal, options = {}) {
  const browseId = playlistId.startsWith('VL') ? playlistId : `VL${playlistId}`;
  const data = await innerTubeRequest('browse', { browseId }, { ...options, signal });
  const title = readText(data?.header?.playlistHeaderRenderer?.title)
    || readText(data?.header?.pageHeaderRenderer?.pageTitle)
    || readText(data?.metadata?.playlistMetadataRenderer?.title)
    || 'Playlist';
  const { items, continuation } = extractBrowseItems(data);
  const tagged = items.map(it => it.kind === 'video' && !it.playlistId ? { ...it, playlistId: playlistId.replace(/^VL/, '') } : it);
  return { title, playlistId: playlistId.replace(/^VL/, ''), items: tagged, continuation };
}

export async function fetchActiveQueue(videoId, listId, signal, options = {}) {
  if (!listId) return { title: 'Playlist', items: [], continuation: '' };
  const data = await innerTubeRequest('next', { videoId, playlistId: listId }, { ...options, signal });
  const pl = data?.contents?.twoColumnWatchNextResults?.playlist?.playlist;
  const title = readText(pl?.title) || 'Current Playlist';
  const { items } = extractBrowseItems(pl || data);
  return { title, playlistId: listId, items, continuation: '' };
}

export async function fetchPlaylistsHub(listId, signal, options = {}) {
  const builtIn = [];
  if (listId) {
    builtIn.push({
      kind: 'playlist', playlistId: listId, title: 'Current Playlist',
      author: 'Active Queue', channelId: '', thumbnail: '', duration: 'Active', isLive: false, resumePercent: 0, meta: 'Playing now'
    });
  }
  if (!isSignedIn(options.cookieString)) {
    return {
      items: builtIn,
      continuation: '',
      notice: builtIn.length ? '' : 'Sign in to YouTube in Chromium to view saved Playlists & Watch Later.'
    };
  }
  builtIn.push(
    { kind: 'playlist', playlistId: 'WL', title: 'Watch Later', author: 'Library', channelId: '', thumbnail: '', duration: 'WL', isLive: false, resumePercent: 0, meta: 'Saved queue' },
    { kind: 'playlist', playlistId: 'LL', title: 'Liked Videos', author: 'Library', channelId: '', thumbnail: '', duration: 'Liked', isLive: false, resumePercent: 0, meta: 'Library' }
  );
  let saved = { items: [], continuation: '' };
  try {
    const data = await innerTubeRequest('browse', { browseId: 'FEplaylist_aggregation' }, { ...options, signal });
    saved = extractBrowseItems(data);
  } catch {
    try {
      const data = await innerTubeRequest('browse', { browseId: 'FElibrary' }, { ...options, signal });
      saved = extractBrowseItems(data);
    } catch {}
  }
  const seen = new Set(builtIn.map(p => p.playlistId));
  const merged = [...builtIn, ...saved.items.filter(i => i.kind === 'playlist' && !seen.has(i.playlistId))];
  return { items: merged, continuation: saved.continuation };
}

export async function fetchContinuation(continuation, signal, options = {}) {
  if (!continuation) return { items: [], continuation: '' };
  const data = await innerTubeRequest('browse', { continuation }, { ...options, signal });
  return extractBrowseItems(data, options);
}
