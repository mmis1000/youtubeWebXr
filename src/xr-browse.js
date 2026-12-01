import { colors as C, fontStack } from './theme.js';

export const BROWSE_WIDTH = 1600;
export const BROWSE_HEIGHT = 960;
export const BROWSE_PAGE_SIZE = 6; // 3 cols x 2 rows

const font = (weight, size) => `${weight} ${size}px ${fontStack}`;
function rounded(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r); }

export class ThumbnailCache {
  constructor(onLoad, maxEntries = 48) {
    this.onLoad = onLoad; this.maxEntries = maxEntries;
    this.map = new Map();
  }
  get(url) {
    if (!url || typeof Image === 'undefined') return null;
    let entry = this.map.get(url);
    if (entry) {
      // Refresh LRU order
      this.map.delete(url);
      this.map.set(url, entry);
      return entry.ready ? entry.img : null;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    entry = { img, ready: false };
    this.map.set(url, entry);
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    img.onload = () => { entry.ready = true; this.onLoad?.(); };
    img.onerror = () => { entry.ready = false; };
    img.src = url;
    return null;
  }
  clear() { this.map.clear(); }
}

function wrapLines(c, text, maxWidth, maxLines = 2) {
  const raw = String(text || '').trim();
  if (!raw) return [''];
  const lines = [];
  let line = '';
  for (const ch of raw) {
    const test = line + ch;
    if (c.measureText(test).width > maxWidth && line) {
      lines.push(line.trimEnd());
      line = ch === ' ' ? '' : ch;
      if (lines.length === maxLines) {
        let last = lines[maxLines - 1];
        while (last && c.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
        lines[maxLines - 1] = last + '…';
        return lines;
      }
    } else {
      line = test;
    }
  }
  if (line) lines.push(line.trimEnd());
  return lines.slice(0, maxLines);
}

export function paintBrowse(c, state, { hovered = [], pressed = [], thumbnails = null, now = 0 } = {}) {
  const buttons = [];
  const fit = (value, width) => {
    let text = String(value || '');
    if (c.measureText(text).width <= width) return text;
    while (text && c.measureText(text + '…').width > width) text = text.slice(0, -1);
    return text + '…';
  };
  const button = (id, label, x, y, w, h, { selected = false, disabled = false, align = 'center', fill } = {}) => {
    buttons.push({ id, label, x, y, w, h, disabled });
    const over = !disabled && hovered.includes(id), down = !disabled && pressed.includes(id);
    const bg = disabled ? C.raised : down ? C.hover : selected ? C.text : over ? C.hover : fill || C.raised;
    const fg = disabled ? C.dim : selected ? C.surface : C.text;
    rounded(c, x, y, w, h, Math.min(20, h / 2));
    c.fillStyle = bg; c.fill();
    if (over || down) {
      rounded(c, x - 3, y - 3, w + 6, h + 6, Math.min(23, h / 2 + 3));
      c.strokeStyle = down ? C.text : C.ring; c.lineWidth = 3; c.stroke();
    }
    c.font = font(600, 24); c.fillStyle = fg; c.textBaseline = 'middle';
    if (align === 'left') {
      c.textAlign = 'left';
      c.fillText(fit(label, w - 36), x + 20, y + h / 2);
    } else {
      c.textAlign = 'center';
      c.fillText(fit(label, w - 24), x + w / 2, y + h / 2);
    }
    c.textBaseline = 'alphabetic';
  };

  c.clearRect(0, 0, 2048, 1024);
  rounded(c, 2, 2, BROWSE_WIDTH - 4, BROWSE_HEIGHT - 4, 32);
  c.fillStyle = C.surface; c.fill();
  c.strokeStyle = C.line; c.lineWidth = 2; c.stroke();

  // Left navigation rail
  c.fillStyle = C.text; c.font = font(700, 28); c.textAlign = 'left';
  c.fillText('YouTube VR', 36, 70);

  const tabs = [
    ['tab:author', state.authorLabel ? fit(state.authorLabel, 210) : 'Author'],
    ['tab:subscriptions', 'Subscriptions'],
    ['tab:history', 'History'],
    ['tab:playlists', 'Playlists']
  ];
  tabs.forEach(([id, label], i) => {
    const key = id.split(':')[1];
    button(id, label, 28, 124 + i * 86, 252, 72, {
      selected: state.tab === key,
      disabled: key === 'author' && !state.channelId,
      align: 'left'
    });
  });

  button('browse-close', '✕ Back to Video', 28, BROWSE_HEIGHT - 96, 252, 72);

  // Vertical divider
  c.strokeStyle = C.line; c.lineWidth = 2;
  c.beginPath(); c.moveTo(304, 24); c.lineTo(304, BROWSE_HEIGHT - 24); c.stroke();

  // Header & sub-tabs
  const headerX = 332;
  c.fillStyle = C.text; c.font = font(700, 32); c.textAlign = 'left';
  c.fillText(fit(state.heading || 'Browse', 620), headerX, 70);

  if (state.tab === 'author' && state.subTabs?.length) {
    let sx = headerX;
    for (const st of state.subTabs.slice(0, 4)) {
      const w = 132;
      button(`subtab:${st.params}`, st.title, sx, 90, w, 54, { selected: st.selected });
      sx += w + 12;
    }
  } else if (state.tab === 'playlists' && state.activePlaylistId) {
    button('playlist-back', '‹ All Playlists', headerX, 90, 200, 54);
  }
  button('browse-refresh', 'Refresh', BROWSE_WIDTH - 168, 30, 140, 62);

  // Content area (3 x 2 grid)
  const gridTop = state.tab === 'author' && state.subTabs?.length || (state.tab === 'playlists' && state.activePlaylistId) ? 162 : 114;
  const gridHeight = BROWSE_HEIGHT - gridTop - 104;
  const cols = 3, rows = 2, gapX = 20, gapY = 18;
  const cardW = Math.floor((BROWSE_WIDTH - headerX - 28 - gapX * (cols - 1)) / cols);
  const cardH = Math.floor((gridHeight - gapY * (rows - 1)) / rows);

  if (state.loading && !state.items?.length) {
    c.fillStyle = C.sub; c.font = font(500, 28); c.textAlign = 'center';
    const dots = '.'.repeat((Math.floor(now / 350) % 3) + 1);
    c.fillText(`Loading${dots}`, headerX + (BROWSE_WIDTH - headerX - 28) / 2, gridTop + gridHeight / 2);
  } else if (state.error || state.notice) {
    c.fillStyle = state.error ? C.warn : C.sub; c.font = font(500, 26); c.textAlign = 'center';
    c.fillText(fit(state.error || state.notice, 1180), headerX + (BROWSE_WIDTH - headerX - 28) / 2, gridTop + gridHeight / 2);
  } else if (!state.items?.length) {
    c.fillStyle = C.sub; c.font = font(500, 26); c.textAlign = 'center';
    c.fillText('No videos found.', headerX + (BROWSE_WIDTH - headerX - 28) / 2, gridTop + gridHeight / 2);
  } else {
    const startIdx = state.page * BROWSE_PAGE_SIZE;
    const pageItems = state.items.slice(startIdx, startIdx + BROWSE_PAGE_SIZE);
    pageItems.forEach((item, idx) => {
      const col = idx % cols, row = Math.floor(idx / cols);
      const x = headerX + col * (cardW + gapX);
      const y = gridTop + row * (cardH + gapY);
      const thumbH = Math.min(208, Math.floor(cardH * 0.62));
      const authorH = 42;
      const cardId = `card:${startIdx + idx}`;
      const authorBtnId = `card-author:${startIdx + idx}`;
      const isCurrent = item.kind === 'video' && item.videoId === state.currentVideoId;

      const over = hovered.includes(cardId), down = pressed.includes(cardId);
      buttons.push({ id: cardId, label: item.title, x, y, w: cardW, h: cardH - authorH, disabled: false });
      rounded(c, x, y, cardW, cardH, 16);
      c.fillStyle = down ? C.hover : over ? '#2c3039' : C.raised; c.fill();
      if (isCurrent) {
        c.strokeStyle = C.accent; c.lineWidth = 3; c.stroke();
      } else if (over || down) {
        c.strokeStyle = down ? C.text : C.ring; c.lineWidth = 3; c.stroke();
      }

      // Thumbnail
      c.save();
      rounded(c, x + 6, y + 6, cardW - 12, thumbH - 6, 12);
      c.clip();
      const img = thumbnails?.get(item.thumbnail);
      if (img) {
        c.drawImage(img, x + 6, y + 6, cardW - 12, thumbH - 6);
      } else {
        c.fillStyle = '#1b1e25';
        c.fillRect(x + 6, y + 6, cardW - 12, thumbH - 6);
        if (item.kind === 'playlist') {
          c.fillStyle = C.sub; c.font = font(600, 26); c.textAlign = 'center'; c.textBaseline = 'middle';
          c.fillText(item.duration || 'Playlist', x + cardW / 2, y + thumbH / 2);
          c.textBaseline = 'alphabetic';
        }
      }
      // Resume progress bar
      if (item.resumePercent > 0) {
        const barW = (cardW - 12) * (item.resumePercent / 100);
        c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect(x + 6, y + thumbH - 6, cardW - 12, 6);
        c.fillStyle = C.accent; c.fillRect(x + 6, y + thumbH - 6, barW, 6);
      }
      c.restore();

      // Duration / LIVE / Upcoming / Playlist badge
      if (item.duration) {
        c.font = font(600, 18);
        const badgeText = item.isLive ? '● LIVE' : item.duration;
        const maxBadgeW = cardW - 28;
        const bw = Math.min(maxBadgeW, c.measureText(badgeText).width + 20);
        rounded(c, x + cardW - bw - 14, y + thumbH - 34, bw, 26, 6);
        c.fillStyle = item.isLive ? C.accent : item.isUpcoming ? 'rgba(37,99,235,0.94)' : 'rgba(15,17,22,0.88)';
        c.fill();
        c.fillStyle = C.text; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText(fit(badgeText, bw - 12), x + cardW - bw / 2 - 14, y + thumbH - 21);
        c.textBaseline = 'alphabetic';
      }

      // Title (2 lines)
      c.font = font(600, 20); c.fillStyle = C.text; c.textAlign = 'left';
      const lines = wrapLines(c, item.title, cardW - 24, 2);
      lines.forEach((line, li) => c.fillText(line, x + 12, y + thumbH + 26 + li * 25));

      // Clickable channel / author footer chip
      const canJumpAuthor = Boolean(item.channelId && item.kind === 'video');
      const overAuthor = canJumpAuthor && hovered.includes(authorBtnId);
      if (canJumpAuthor) {
        buttons.push({ id: authorBtnId, label: item.author, x: x + 6, y: y + cardH - authorH, w: cardW - 12, h: authorH - 4, disabled: false });
      }
      if (overAuthor) {
        rounded(c, x + 8, y + cardH - authorH + 2, cardW - 16, authorH - 8, 10);
        c.fillStyle = C.hover; c.fill();
      }
      c.font = font(500, 18); c.fillStyle = overAuthor ? C.text : C.sub; c.textAlign = 'left';
      const subText = item.author || item.meta || '';
      c.fillText(fit(canJumpAuthor ? `${subText} ›` : subText, cardW - 24), x + 12, y + cardH - 14);
    });
  }

  // Footer pagination
  const totalPages = Math.max(1, Math.ceil((state.items?.length || 0) / BROWSE_PAGE_SIZE));
  const hasNext = state.page + 1 < totalPages || Boolean(state.continuation);
  const footY = BROWSE_HEIGHT - 84;
  button('browse-prev', '‹ Prev', headerX, footY, 150, 62, { disabled: state.page <= 0 });
  c.font = font(500, 22); c.fillStyle = C.sub; c.textAlign = 'center'; c.textBaseline = 'middle';
  const pageText = state.loading && state.items?.length
    ? 'Loading more…'
    : `Page ${state.page + 1} / ${totalPages}${state.continuation ? '+' : ''}`;
  c.fillText(pageText, headerX + (BROWSE_WIDTH - headerX - 28) / 2, footY + 31);
  c.textBaseline = 'alphabetic';
  button('browse-next', 'Next ›', BROWSE_WIDTH - 178, footY, 150, 62, { disabled: !hasNext || state.loading });

  return buttons;
}
