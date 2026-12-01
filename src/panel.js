import { colors as C, fontStack } from './theme.js';
import { chapterAt } from './chapters.js';

export const PANEL_HEIGHT = 312;
export const CAPTION_HEIGHT = 192;
export const qualityPageSize = count => count > 6 ? 4 : 6;
export const captionPageSize = count => count > 5 ? 3 : 5;
export const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];
export const PROJECTION_OPTIONS = [
  ['auto', 'Auto'],
  ['cinema', '2D'],
  ['cinema-sbs', '3D SBS'],
  ['cinema-tb', '3D TB'],
  ['sbs', '180 SBS'],
  ['tb', '180 TB'],
  ['mono', '180 Mono'],
];
const font = (weight, size) => `${weight} ${size}px ${fontStack}`;
const timeLabel = time => {
  const neg = time < 0;
  const n = Math.max(0, Math.floor(Math.abs(time) || 0));
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), s = n % 60;
  const body = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  return neg ? `-${body}` : body;
};
const speedLabel = rate => `${Number((rate || 1).toFixed(2))}×`;
function rounded(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r); }
function icon(c, name, x, y, size, color, angle = 0) {
  c.save(); c.translate(x, y); c.fillStyle = color; c.strokeStyle = color;
  c.lineWidth = Math.max(2.5, size * .09); c.lineCap = 'round'; c.lineJoin = 'round';
  if (name === 'play') { c.beginPath(); c.moveTo(-size*.26,-size*.36); c.lineTo(size*.4,0); c.lineTo(-size*.26,size*.36); c.closePath(); c.fill(); }
  if (name === 'pause') { rounded(c,-size*.3,-size*.34,size*.2,size*.68,3); c.fill(); rounded(c,size*.1,-size*.34,size*.2,size*.68,3); c.fill(); }
  if (name === 'back' || name === 'forward') {
    const direction = name === 'back' ? -1 : 1;
    c.beginPath(); c.arc(0,0,size*.44,-Math.PI*.5,direction<0?Math.PI*1.1:-Math.PI*1.1,direction>0); c.stroke();
    c.beginPath(); c.moveTo(0,-size*.44); c.lineTo(-direction*size*.17,-size*.58);
    c.moveTo(0,-size*.44); c.lineTo(-direction*size*.17,-size*.27); c.stroke();
    c.font = font(600,22); c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('10',0,2);
  }
  if (name === 'recenter') {
    c.beginPath(); c.arc(0,0,size*.28,0,Math.PI*2); c.stroke(); c.beginPath(); c.arc(0,0,size*.08,0,Math.PI*2); c.fill();
    for (const [a,b] of [[0,-1],[0,1],[-1,0],[1,0]]) { c.beginPath(); c.moveTo(a*size*.28,b*size*.28); c.lineTo(a*size*.46,b*size*.46); c.stroke(); }
  }
  if (name === 'hide') {
    c.beginPath(); c.ellipse(0,0,size*.4,size*.24,0,0,Math.PI*2); c.stroke(); c.beginPath(); c.arc(0,0,size*.1,0,Math.PI*2); c.fill();
    c.beginPath(); c.moveTo(-size*.38,-size*.34); c.lineTo(size*.38,size*.34); c.stroke();
  }
  if (name === 'volume' || name === 'muted') {
    c.beginPath();
    c.moveTo(-size*.36,-size*.14); c.lineTo(-size*.16,-size*.14); c.lineTo(size*.06,-size*.34);
    c.lineTo(size*.06,size*.34); c.lineTo(-size*.16,size*.14); c.lineTo(-size*.36,size*.14); c.closePath(); c.fill();
    if (name === 'muted') {
      c.beginPath(); c.moveTo(size*.18,-size*.16); c.lineTo(size*.42,size*.16);
      c.moveTo(size*.42,-size*.16); c.lineTo(size*.18,size*.16); c.stroke();
    } else {
      c.beginPath(); c.arc(size*.1,0,size*.2,-Math.PI*.35,Math.PI*.35); c.stroke();
      c.beginPath(); c.arc(size*.1,0,size*.35,-Math.PI*.38,Math.PI*.38); c.stroke();
    }
  }
  if (name === 'warn') {
    c.beginPath(); c.moveTo(0,-size*.4); c.lineTo(size*.42,size*.34); c.lineTo(-size*.42,size*.34); c.closePath(); c.stroke();
    c.beginPath(); c.moveTo(0,-size*.12); c.lineTo(0,size*.1); c.stroke(); c.beginPath(); c.arc(0,size*.23,size*.035,0,Math.PI*2); c.fill();
  }
  if (name === 'spin') { c.rotate(angle); c.beginPath(); c.arc(0,0,size*.34,-Math.PI/2,Math.PI*.9); c.stroke(); }
  c.restore();
}

export function paintPanel(c, s, { hovered = [], pressed = [], dragRatio, hoverRatio, menu = false, menuPage = 0, now = 0 } = {}) {
  const isLive = !!s.isLive;
  const seekStart = Number.isFinite(s.seekStart) ? s.seekStart : 0;
  const seekEnd = Number.isFinite(s.seekEnd) ? s.seekEnd : (Number.isFinite(s.duration) ? s.duration : 0);
  const span = Math.max(0, seekEnd - seekStart);
  const transportBlocked = s.busy || !!s.error || (!isLive && !(span > 0));
  const canSeek = !s.busy && !s.error && (s.seekable !== undefined ? !!s.seekable : span > 0) && span > 0;
  const buttons = [], blocked = transportBlocked;
  const activeMenu = menu === true ? 'quality' : menu || '';
  const fit = (value, width) => {
    let text = String(value); if (c.measureText(text).width <= width) return text;
    while (text && c.measureText(text + '…').width > width) text = text.slice(0, -1);
    return text + '…';
  };
  const button = (id, label, x, y, w, h, { glyph, primary = false, disabled = false, fill, color, selected = false, pending = false, bare = false } = {}) => {
    buttons.push({ id, label, x, y, w, h, disabled });
    const over = !disabled && hovered.includes(id), down = !disabled && pressed.includes(id);
    const background = disabled ? C.raised : down ? C.hover : primary || selected ? over ? '#ffffff' : C.text : over ? C.hover : fill || C.raised;
    const foreground = disabled ? C.dim : down ? C.text : primary || selected ? C.surface : color || C.text;
    if (!bare || over || down) { rounded(c,x,y,w,h,h/2); c.fillStyle=background; c.fill(); }
    if (over || down) { rounded(c,x-5,y-5,w+10,h+10,h/2+5); c.strokeStyle=down?C.text:C.ring; c.lineWidth=3; c.stroke(); }
    c.font=font(600,24); c.textAlign='center'; c.textBaseline='middle';
    if (label && (glyph || pending)) {
      const total = c.measureText(label).width + 32;
      icon(c,pending?'spin':glyph,x+w/2-total/2+12,y+h/2,24,foreground,now/240);
      c.fillStyle=foreground; c.fillText(label,x+w/2+16,y+h/2);
    } else if (glyph || pending) icon(c,pending?'spin':glyph,x+w/2,y+h/2,primary?46:40,foreground,now/240);
    else { c.fillStyle=foreground; c.fillText(label,x+w/2,y+h/2); }
    c.textBaseline='alphabetic';
  };
  c.clearRect(0,0,1024,512);
  rounded(c,1,1,1022,PANEL_HEIGHT-2,36); c.fillStyle=C.surface; c.fill(); c.strokeStyle=C.line; c.lineWidth=2; c.stroke();
  c.textAlign='left'; c.fillStyle=C.text; c.font=font(600,30);
  const titleMax = activeMenu ? 720 : 484;
  c.fillText(fit(s.title || 'YouTube WebXR', titleMax),48,62);
  c.font=font(400,s.error?24:23); c.fillStyle=s.error?C.warn:C.sub;
  if (s.error || s.busy) {
    icon(c,s.error?'warn':'spin',60,92,26,s.error?C.warn:C.sub,now/240);
    c.fillText(fit(s.error || s.status || `Loading ${s.requestedQuality}p…`, titleMax - 36),84,100);
  } else c.fillText(fit(`${s.quality ? s.quality + 'p · ' : ''}${s.layout || 'Stereo 180°'}${s.author ? ' · ' + s.author : ''}`, titleMax),48,100);
  button('hide-ui','',900,30,76,76,{glyph:'hide',bare:true,color:C.sub});
  if (activeMenu) button('exit','Exit',788,32,100,72);
  else {
    button('browse-author', 'Channel', 548, 32, 116, 72, { disabled: !s.channelId });
    button('browse', 'Browse', 672, 32, 112, 72);
    button('speed', speedLabel(s.playbackRate), 792, 32, 96, 72, { disabled: blocked });
  }

  const elapsed = isLive && !canSeek
    ? seekEnd
    : (dragRatio == null ? (s.time || 0) : seekStart + dragRatio * span);
  const fraction = isLive && !canSeek
    ? 1
    : Math.max(0, Math.min(1, span > 0 ? (elapsed - seekStart) / span : 0));
  const playhead = 128 + 768 * fraction;
  const behindLive = isLive ? Math.max(0, seekEnd - elapsed) : 0;
  const atLiveEdge = isLive && (!canSeek || (dragRatio == null && s.atLiveHead) || behindLive < 12);
  buttons.push({id:'seek',label:'Seek',x:128,y:114,w:768,h:72,disabled:!canSeek});
  c.font=font(500,22); c.fillStyle=C.sub; c.textAlign='right';
  const leftLabel = isLive ? (atLiveEdge ? 'LIVE' : timeLabel(-behindLive)) : timeLabel(elapsed);
  c.fillText(leftLabel, 108, 158);
  if (isLive) {
    if (canSeek && !atLiveEdge) {
      button('live-edge', '● LIVE', 904, 114, 108, 72, { bare: true, color: C.sub });
    } else {
      c.fillStyle = C.accent; c.font = font(600, 22); c.textAlign = 'left';
      c.fillText('● LIVE', 912, 158);
    }
  } else {
    c.textAlign='left'; c.fillText(timeLabel(seekEnd),916,158);
  }
  rounded(c,128,146,768,8,4); c.fillStyle=C.track; c.fill();
  if (fraction > 0) { rounded(c,128,146,Math.max(8,768*fraction),8,4); c.fillStyle=(!canSeek && !isLive) || transportBlocked ? C.dim : C.accent; c.fill(); }
  const chapters = !isLive && Array.isArray(s.chapters) && s.chapters.length > 1 ? s.chapters : null;
  if (chapters && span > 0) {
    c.fillStyle = C.surface;
    for (const ch of chapters) {
      if (ch.start <= seekStart || ch.start >= seekEnd) continue;
      const cx = 128 + 768 * ((ch.start - seekStart) / span);
      c.fillRect(cx - 1.5, 145, 3, 10);
    }
  }
  const seekHover = canSeek && (hovered.includes('seek') || dragRatio != null);
  c.beginPath(); c.arc(playhead,150,seekHover?14:10,0,Math.PI*2); c.fillStyle=(!canSeek && !isLive) || transportBlocked ? C.dim : C.text; c.fill();
  if (seekHover) {
    const ratio = dragRatio ?? hoverRatio ?? fraction;
    const hoverTime = seekStart + ratio * span;
    const baseTip = isLive ? ((seekEnd - hoverTime) < 12 ? 'LIVE' : timeLabel(-(seekEnd - hoverTime))) : timeLabel(hoverTime);
    const ch = chapters ? chapterAt(chapters, hoverTime) : null;
    c.font=font(600,22); c.fillStyle=C.text; c.textAlign='center';
    const tip = ch ? fit(`${baseTip} · ${ch.title}`, 460) : baseTip;
    const tipHalf = c.measureText(tip).width / 2;
    const tipX = Math.max(128 + tipHalf, Math.min(896 - tipHalf, 128 + 768 * ratio));
    c.fillText(tip, tipX, 128);
  }
  const quality = s.busy || s.error ? s.requestedQuality : s.quality;
  if (activeMenu === 'quality') {
    const qualities=s.qualities || [], paged=qualities.length>6, size=qualityPageSize(qualities.length);
    button('menu-back','‹ Back',48,204,112,72);
    if (paged) button('quality-previous','‹',176,204,72,72,{disabled:menuPage===0});
    const start=paged?264:184, width=paged?132:(792-Math.max(0,qualities.length-1)*12)/Math.max(1,qualities.length), gap=paged?16:12;
    for (const [i,height] of qualities.slice(menuPage*size,(menuPage+1)*size).entries()) {
      button(`quality:${height}`,`${height}p`,start+i*(width+gap),204,width,72,
        {selected:height===s.quality&&!s.busy,pending:s.busy&&!s.quality&&height===s.requestedQuality});
    }
    if (paged) button('quality-next','Next ›',856,204,120,72,{disabled:(menuPage+1)*size>=qualities.length});
  } else if (activeMenu === 'captions') {
    const tracks = s.captionTracks || [], paged = tracks.length > 5, size = captionPageSize(tracks.length);
    button('menu-back','‹ Back',48,204,112,72);
    button('caption:off', 'Off', 176, 204, 88, 72, { selected: !s.captionTrackId });
    if (paged) button('captions-previous', '‹', 276, 204, 64, 72, { disabled: menuPage === 0 });
    const start = paged ? 352 : 276;
    const availW = paged ? (844 - start) : (976 - start);
    const slice = tracks.slice(menuPage * size, (menuPage + 1) * size);
    const gap = 10;
    const width = (availW - Math.max(0, slice.length - 1) * gap) / Math.max(1, slice.length);
    for (const [i, track] of slice.entries()) {
      c.font = font(600, 22);
      const label = fit(track.label || track.lang || 'CC', width - 20);
      button(`caption:${track.id}`, label, start + i * (width + gap), 204, width, 72,
        { selected: track.id === s.captionTrackId });
    }
    if (paged) button('captions-next', 'Next ›', 856, 204, 120, 72, { disabled: (menuPage + 1) * size >= tracks.length });
  } else if (activeMenu === 'projection') {
    button('menu-back','‹ Back',48,204,112,72);
    const gap = 10;
    const width = (792 - (PROJECTION_OPTIONS.length - 1) * gap) / PROJECTION_OPTIONS.length;
    const currentMode = s.projectionMode || 'auto';
    for (const [i, [val, label]] of PROJECTION_OPTIONS.entries()) {
      button(`projection:${val}`, label, 184 + i * (width + gap), 204, width, 72,
        { selected: currentMode === val, disabled: s.busy });
    }
  } else if (activeMenu === 'speed') {
    button('menu-back','‹ Back',48,204,112,72);
    const width = (792 - (SPEED_OPTIONS.length - 1) * 12) / SPEED_OPTIONS.length;
    for (const [i, rate] of SPEED_OPTIONS.entries()) {
      button(`speed:${rate}`, speedLabel(rate), 184 + i * (width + 12), 204, width, 72,
        { selected: Math.abs((s.playbackRate || 1) - rate) < 0.01 });
    }
  } else if (activeMenu === 'audio') {
    const vol = Math.round((s.muted ? 0 : (s.volume ?? 1)) * 100);
    button('menu-back','‹ Back',48,204,112,72);
    button('mute', s.muted ? 'Unmute' : 'Mute', 184, 204, 148, 72, { glyph: s.muted ? 'muted' : 'volume', selected: !!s.muted });
    button('vol-down', '−', 348, 204, 80, 72);
    c.font = font(600, 24); c.fillStyle = C.text; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(`${vol}%`, 472, 240); c.textBaseline = 'alphabetic';
    button('vol-up', '+', 516, 204, 80, 72);
    if (s.cinema) {
      const pct = Math.round((s.cinemaScale ?? 1) * 100);
      button('zoom-out', '−', 640, 204, 80, 72);
      c.font = font(600, 22); c.fillStyle = C.sub; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(`Screen ${pct}%`, 800, 240); c.textBaseline = 'alphabetic';
      button('zoom-in', '+', 896, 204, 80, 72);
    } else {
      button('spatial-audio', s.spatialAudio ? 'Spatial: On' : 'Spatial: Off', 640, 204, 336, 72,
        { selected: !!s.spatialAudio, disabled: !s.spatialAudioSupported });
    }
  } else {
    button('recenter','Recenter',48,204,170,72,{glyph:'recenter'});
    button('audio','',230,202,72,76,{glyph:s.muted?'muted':'volume'});
    button('captions','CC',312,204,72,72,{selected:!!s.captionTrackId,disabled:!s.captionTracks?.length});
    button('back','',396,202,72,76,{glyph:'back',disabled:!canSeek});
    if (s.error) button('retry','Retry',468,204,108,72,{fill:C.warn,color:C.surface});
    else button('toggle','',478,194,88,92,{glyph:s.busy?'spin':s.paused?'play':'pause',primary:true,disabled:transportBlocked});
    button('forward','',576,202,72,76,{glyph:'forward',disabled:!canSeek});
    button('projection','View',658,204,82,72,{selected:!!s.projectionMode && s.projectionMode !== 'auto',disabled:s.busy});
    button('quality',`${quality ? quality + 'p' : '…'} ▾`,750,204,124,72,{disabled:!s.qualities?.length});
    button('exit','Exit',884,204,92,72);
  }
  return buttons;
}

export function paintCaptions(c, text) {
  c.clearRect(0, 0, 1024, 256);
  const clean = String(text || '').trim();
  if (!clean) return false;
  c.font = font(600, 34);
  const maxWidth = 920;
  const lines = [];
  for (const rawLine of clean.split('\n')) {
    const words = rawLine.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (c.measureText(candidate).width <= maxWidth || !current) current = candidate;
      else { lines.push(current); current = word; }
    }
    if (current) lines.push(current);
  }
  const visible = lines.slice(-3);
  if (!visible.length) return false;
  const lineH = 44;
  const padX = 28, padY = 18;
  const widest = Math.min(maxWidth, Math.max(...visible.map(l => c.measureText(l).width)));
  const boxW = Math.min(980, widest + padX * 2);
  const boxH = visible.length * lineH + padY * 2;
  const boxX = (1024 - boxW) / 2;
  const boxY = Math.max(4, CAPTION_HEIGHT - boxH - 8);
  rounded(c, boxX, boxY, boxW, boxH, 20);
  c.fillStyle = 'rgba(15, 15, 15, 0.80)';
  c.fill();
  c.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  c.lineWidth = 2;
  c.stroke();
  c.fillStyle = '#ffffff';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (const [i, line] of visible.entries()) {
    c.fillText(line, 512, boxY + padY + lineH * (i + 0.5), maxWidth);
  }
  c.textBaseline = 'alphabetic';
  return true;
}
