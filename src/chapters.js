function textFromField(field) {
  if (!field) return '';
  if (typeof field === 'string') return field;
  if (typeof field.simpleText === 'string') return field.simpleText;
  if (Array.isArray(field.runs)) return field.runs.map(r => r?.text || '').join('');
  return '';
}

export function parseTimestampSeconds(str) {
  const parts = String(str || '').trim().split(':').map(p => Number(p));
  if (parts.length < 2 || parts.length > 3 || parts.some(n => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function normalizeChapters(list, duration = 0) {
  const byStart = new Map();
  for (const item of list) {
    if (!Number.isFinite(item?.start) || item.start < 0) continue;
    if (duration > 0 && item.start >= duration) continue;
    const title = String(item.title || '').replace(/\s+/g, ' ').trim();
    if (!title) continue;
    const key = Math.floor(item.start);
    if (!byStart.has(key)) byStart.set(key, { start: item.start, title });
  }
  return [...byStart.values()].sort((a, b) => a.start - b.start);
}

export function extractChaptersFromDescription(description, duration = 0) {
  if (!description || typeof description !== 'string') return [];
  const found = [];
  const lineRe = /^\s*(?:\[|\()?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\]|\))?\s*(?:[-–—|•:]+\s*)?(.+?)\s*$/;
  for (const line of description.split(/\r?\n/)) {
    const m = lineRe.exec(line);
    if (!m) continue;
    const h = m[1] ? Number(m[1]) : 0;
    const min = Number(m[2]);
    const sec = Number(m[3]);
    if (min >= 60 && m[1]) continue;
    if (sec >= 60) continue;
    const start = h * 3600 + min * 60 + sec;
    const title = m[4].replace(/^[-–—|•:\s]+/, '').trim();
    if (title) found.push({ start, title });
  }
  if (found.length < 2) return [];
  // Require timestamps to start near the beginning and be strictly increasing (matches YouTube chapter rules).
  if (found[0].start > 30) return [];
  for (let i = 1; i < found.length; i++) {
    if (found[i].start <= found[i - 1].start) return [];
  }
  return normalizeChapters(found, duration);
}

export function extractChapters(initialData, description = '', duration = 0) {
  const raw = [];
  const markersMap = initialData?.playerOverlays?.playerOverlayRenderer
    ?.decoratedPlayerBarRenderer?.decoratedPlayerBarRenderer
    ?.playerBar?.multiMarkersPlayerBarRenderer?.markersMap;
  if (Array.isArray(markersMap)) {
    const entry = markersMap.find(m => m?.key === 'DESCRIPTION_CHAPTERS')
      || markersMap.find(m => m?.key === 'AUTO_CHAPTERS')
      || markersMap.find(m => Array.isArray(m?.value?.chapters));
    const chapters = entry?.value?.chapters;
    if (Array.isArray(chapters)) {
      for (const item of chapters) {
        const cr = item?.chapterRenderer;
        if (!cr) continue;
        const startMs = Number(cr.timeRangeStartMillis);
        const title = textFromField(cr.title);
        if (Number.isFinite(startMs) && title) raw.push({ start: startMs / 1000, title });
      }
    }
  }
  if (!raw.length && Array.isArray(initialData?.engagementPanels)) {
    for (const panel of initialData.engagementPanels) {
      const contents = panel?.engagementPanelSectionListRenderer?.content
        ?.macroMarkersListRenderer?.contents;
      if (!Array.isArray(contents)) continue;
      for (const item of contents) {
        const mr = item?.macroMarkersListItemRenderer;
        if (!mr) continue;
        const title = textFromField(mr.title);
        const startSec = mr?.onTap?.watchEndpoint?.startTimeSeconds
          ?? parseTimestampSeconds(textFromField(mr.timeDescription));
        if (Number.isFinite(startSec) && title) raw.push({ start: startSec, title });
      }
      if (raw.length) break;
    }
  }
  const structured = normalizeChapters(raw, duration);
  if (structured.length >= 2) return structured;
  return extractChaptersFromDescription(description, duration);
}

export function chapterAt(chapters, timeSec) {
  if (!Array.isArray(chapters) || !chapters.length || !Number.isFinite(timeSec)) return null;
  let active = null;
  for (let i = 0; i < chapters.length; i++) {
    if (chapters[i].start <= timeSec + 0.05) active = chapters[i];
    else break;
  }
  return active;
}
