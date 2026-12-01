// Pure helpers for YouTube player quality bridging (flat/direct cinema & livestreams)
// and timeline state calculation (VOD, Live with DVR, and Live without DVR).

const LEVEL_TO_HEIGHT = {
  highres: 4320,
  hd2160: 2160,
  hd1440: 1440,
  hd1080: 1080,
  hd720: 720,
  large: 480,
  medium: 360,
  small: 240,
  tiny: 144
};

export function parsePlayerQualities(mp) {
  const byHeight = new Map();
  try {
    const data = mp?.getAvailableQualityData?.();
    if (Array.isArray(data) && data.length) {
      for (const item of data) {
        if (!item?.quality || item.quality === 'auto' || item.isPlayable === false) continue;
        const labelHeight = Number(String(item.qualityLabel || '').match(/^(\d+)p/)?.[1]);
        const height = Number.isInteger(labelHeight) && labelHeight > 0 ? labelHeight : LEVEL_TO_HEIGHT[item.quality];
        if (height && !byHeight.has(height)) byHeight.set(height, item.quality);
      }
    }
    if (!byHeight.size) {
      const levels = mp?.getAvailableQualityLevels?.() || [];
      for (const level of levels) {
        const height = LEVEL_TO_HEIGHT[level];
        if (height && !byHeight.has(height)) byHeight.set(height, level);
      }
    }
  } catch {}
  const heights = [...byHeight.keys()].sort((a, b) => a - b);
  return { heights, byHeight };
}

export function parseCurrentPlayerQuality(mp, fallbackHeight = 0) {
  try {
    const level = mp?.getPlaybackQuality?.();
    if (level && LEVEL_TO_HEIGHT[level]) return LEVEL_TO_HEIGHT[level];
  } catch {}
  return fallbackHeight;
}

export function computeTimelineState(video, videoDetails = null, videoData = null, progressState = null) {
  if (!video) return { isLive: false, seekable: false, seekStart: 0, seekEnd: 0, dvrEnabled: false, atLiveHead: false };
  const duration = video.duration;
  const isLive = Boolean(videoDetails?.isLive || videoData?.isLive || duration === Infinity);
  let seekStart = 0, seekEnd = Number.isFinite(duration) && duration > 0 ? duration : 0;
  let hasSeekable = false;

  // Prefer YouTube's movie_player.getProgressState() when available: on manifestless livestreams,
  // <video>.duration and <video>.seekable.end(0) are padded +3600s past the real live edge!
  const hasProgressRange = progressState
    && Number.isFinite(progressState.seekableStart)
    && Number.isFinite(progressState.seekableEnd)
    && progressState.seekableEnd >= progressState.seekableStart;

  if (isLive && hasProgressRange) {
    seekStart = progressState.seekableStart;
    seekEnd = progressState.seekableEnd;
    hasSeekable = true;
  } else {
    try {
      const s = video.seekable;
      if (s && s.length > 0) {
        const s0 = s.start(0), s1 = s.end(s.length - 1);
        if (Number.isFinite(s0) && Number.isFinite(s1) && s1 >= s0) {
          hasSeekable = true;
          if (isLive) { seekStart = s0; seekEnd = s1; }
        }
      }
    } catch {}
  }

  if (!isLive) {
    return {
      isLive: false,
      seekable: Number.isFinite(seekEnd) && seekEnd > 0,
      seekStart: 0,
      seekEnd,
      dvrEnabled: false,
      atLiveHead: false
    };
  }

  // Live video: two modes — DVR enabled (allowSeeking + allowLiveDvr + seekable window > 15s)
  // vs. non-DVR (live edge only, seeking disabled while Play/Pause remains active).
  const span = Math.max(0, seekEnd - seekStart);
  const explicitNoDvr = progressState?.allowSeeking === false
    || videoData?.allowLiveDvr === false
    || videoDetails?.isLiveDvrEnabled === false;
  const dvrEnabled = !explicitNoDvr && hasSeekable && span > 15;
  const current = Number.isFinite(progressState?.current) ? progressState.current : (video.currentTime || 0);
  const atLiveHead = !dvrEnabled || Boolean(progressState?.isAtLiveHead) || (seekEnd - current) < 12;
  return {
    isLive: true,
    seekable: dvrEnabled,
    seekStart: dvrEnabled ? seekStart : 0,
    seekEnd: dvrEnabled ? seekEnd : Math.max(seekEnd, current),
    dvrEnabled,
    atLiveHead
  };
}
