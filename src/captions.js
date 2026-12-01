const ALLOWED_CAPTION_HOSTS = /(^|\.)(youtube\.com|googlevideo\.com)$/i;

function textFromField(field) {
  if (!field) return '';
  if (typeof field === 'string') return field;
  if (typeof field.simpleText === 'string') return field.simpleText;
  if (Array.isArray(field.runs)) return field.runs.map(r => r?.text || '').join('');
  return '';
}

export function extractCaptionTracks(playerResponse) {
  const list = playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!Array.isArray(list) || !list.length) return [];
  const seen = new Set();
  const tracks = [];
  for (const raw of list) {
    if (!raw?.baseUrl) continue;
    const id = String(raw.vssId || raw.languageCode || tracks.length);
    if (seen.has(id)) continue;
    seen.add(id);
    const label = textFromField(raw.name) || raw.languageCode || 'Captions';
    tracks.push({
      id,
      lang: String(raw.languageCode || ''),
      label: label.trim(),
      baseUrl: String(raw.baseUrl),
      isAuto: raw.kind === 'asr',
    });
  }
  return tracks;
}

export function isAllowedCaptionUrl(rawUrl) {
  try {
    const url = new URL(rawUrl, 'https://www.youtube.com');
    return url.protocol === 'https:' && ALLOWED_CAPTION_HOSTS.test(url.hostname);
  } catch {
    return false;
  }
}

export function parseJson3Captions(payload) {
  const events = payload?.events;
  if (!Array.isArray(events)) return [];
  const cues = [];
  for (const ev of events) {
    if (!Array.isArray(ev?.segs) || !Number.isFinite(ev.tStartMs)) continue;
    const raw = ev.segs.map(s => (typeof s?.utf8 === 'string' ? s.utf8 : '')).join('');
    const text = raw
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(line => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n')
      .trim();
    if (!text) continue;
    const start = ev.tStartMs / 1000;
    const durMs = Number.isFinite(ev.dDurationMs) && ev.dDurationMs > 0 ? ev.dDurationMs : 4000;
    const end = (ev.tStartMs + durMs) / 1000;
    cues.push({ start, end, text });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

export function activeCaptionText(cues, timeSec) {
  if (!Array.isArray(cues) || !cues.length || !Number.isFinite(timeSec)) return '';
  const lines = [];
  const seen = new Set();
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.start > timeSec) break;
    if (timeSec < cue.end) {
      for (const line of cue.text.split('\n')) {
        const clean = line.trim();
        if (clean && !seen.has(clean)) {
          seen.add(clean);
          lines.push(clean);
        }
      }
    }
  }
  return lines.slice(-3).join('\n');
}

export async function fetchCaptionTrack(track, fetchImpl = fetch) {
  if (!track?.baseUrl || !isAllowedCaptionUrl(track.baseUrl)) {
    throw new Error('Invalid caption track URL.');
  }
  const url = new URL(track.baseUrl, 'https://www.youtube.com');
  url.searchParams.set('fmt', 'json3');
  const res = await fetchImpl(url.toString(), { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Caption fetch failed (${res.status}).`);
  const body = typeof res.text === 'function' ? await res.text() : '';
  if (!body || !body.trim()) {
    if (typeof res.text !== 'function' && typeof res.json === 'function') {
      return parseJson3Captions(await res.json());
    }
    return [];
  }
  return parseJson3Captions(JSON.parse(body));
}

export function readDomCaptionText() {
  if (typeof document === 'undefined') return '';
  const nodes = document.querySelectorAll('.ytp-caption-segment');
  if (!nodes.length) return '';
  const lines = [];
  for (const node of nodes) {
    const t = String(node.textContent || '').replace(/\s+/g, ' ').trim();
    if (t) lines.push(t);
  }
  return lines.join('\n');
}

export function observeTimedText(onPayload) {
  if (typeof XMLHttpRequest === 'undefined') return () => {};
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    this.__ytxrCaptionUrl = typeof url === 'string' ? url : String(url || '');
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function(...args) {
    const url = this.__ytxrCaptionUrl || '';
    if (url.includes('/api/timedtext')) {
      this.addEventListener('load', () => {
        try {
          const text = typeof this.responseText === 'string' ? this.responseText : '';
          if (!text || text[0] !== '{') return;
          const cues = parseJson3Captions(JSON.parse(text));
          if (cues.length) {
            const parsed = new URL(url, location.href);
            onPayload({
              videoId: parsed.searchParams.get('v') || '',
              lang: parsed.searchParams.get('lang') || '',
              kind: parsed.searchParams.get('kind') || '',
              cues,
            });
          }
        } catch {}
      }, { once: true });
    }
    return origSend.apply(this, args);
  };
  return () => {
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
  };
}
