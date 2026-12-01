import { identity, transform, anchorMatrix, browseAnchorMatrix, captionAnchorMatrix, panelIntersection, thumbstickDirection, thumbstickVertical } from './xr-math.js';
import { paintPanel, paintCaptions, PANEL_HEIGHT, CAPTION_HEIGHT, qualityPageSize, captionPageSize } from './panel.js';
import { paintBrowse, ThumbnailCache, BROWSE_WIDTH, BROWSE_HEIGHT } from './xr-browse.js';

const halfHeight = PANEL_HEIGHT * .64 / 512 / 2;
const bottomUV = 1 - PANEL_HEIGHT / 512;
const quad = new Float32Array([-.64,-halfHeight,0,0,bottomUV, .64,-halfHeight,0,1,bottomUV, -.64,halfHeight,0,0,1,
  .64,-halfHeight,0,1,bottomUV, .64,halfHeight,0,1,1, -.64,halfHeight,0,0,1]);

const CAPTION_PHYS_W = 1.44;
const capHalfW = CAPTION_PHYS_W / 2;
const capHalfH = CAPTION_PHYS_W * (CAPTION_HEIGHT / 1024) / 2;
const capBottomUV = 1 - CAPTION_HEIGHT / 256;
const captionQuad = new Float32Array([
  -capHalfW,-capHalfH,0,0,capBottomUV, capHalfW,-capHalfH,0,1,capBottomUV, -capHalfW,capHalfH,0,0,1,
  capHalfW,-capHalfH,0,1,capBottomUV, capHalfW,capHalfH,0,1,1, -capHalfW,capHalfH,0,0,1,
]);

const BROWSE_PHYS_W = 1.92;
const BROWSE_PHYS_H = BROWSE_PHYS_W * (BROWSE_HEIGHT / BROWSE_WIDTH);
const bHalfW = BROWSE_PHYS_W / 2, bHalfH = BROWSE_PHYS_H / 2;
const bRightUV = BROWSE_WIDTH / 2048;
const bBottomUV = 1 - BROWSE_HEIGHT / 1024;
const browseQuad = new Float32Array([
  -bHalfW,-bHalfH,0,0,bBottomUV, bHalfW,-bHalfH,0,bRightUV,bBottomUV, -bHalfW,bHalfH,0,0,1,
  bHalfW,-bHalfH,0,bRightUV,bBottomUV, bHalfW,bHalfH,0,bRightUV,1, -bHalfW,bHalfH,0,0,1
]);

const corners = [[-.025, -.065, -.025], [.025, -.065, -.025], [.025, .035, -.025], [-.025, .035, -.025],
  [-.025, -.065, .025], [.025, -.065, .025], [.025, .035, .025], [-.025, .035, .025]];
const edges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
const triangles = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[3,7,6],[3,6,2],[0,4,7],[0,7,3],[1,2,6],[1,6,5]];
const vertices = list => new Float32Array(list.flatMap(p => [...p, 0, 0]));
const body = vertices(triangles.flatMap(t => t.map(i => corners[i])));
const outlinePoints = edges.flatMap(e => e.map(i => corners[i]));
for (let i = 0; i < 24; i++) for (const angle of [i, i + 1]) {
  const a = angle * Math.PI / 12; outlinePoints.push([Math.cos(a) * .047, .035, Math.sin(a) * .047 - .018]);
}
const outline = vertices(outlinePoints);

export class XRControls {
  constructor(gl, getState, action) {
    this.gl = gl; this.getState = getState; this.action = action;
    this.anchor = identity(); this.browseAnchor = identity(); this.captionAnchor = identity();
    this.pointers = new Map(); this.presses = new Map();
    this.sticks = new Map(); this.vSticks = new Map();
    this.visible = true; this.panelHeight = PANEL_HEIGHT; this.menuPage = 0;
    this.canvas = document.createElement('canvas'); this.canvas.width = 1024; this.canvas.height = 512;
    this.ctx = this.canvas.getContext('2d'); this.menu = false; this.buttons = []; this.shaders = [];
    this.captionCanvas = document.createElement('canvas'); this.captionCanvas.width = 1024; this.captionCanvas.height = 256;
    this.captionCtx = this.captionCanvas.getContext('2d'); this.captionSignature = null; this.hasCaptions = false;
    this.browseCanvas = document.createElement('canvas'); this.browseCanvas.width = 2048; this.browseCanvas.height = 1024;
    this.browseCtx = this.browseCanvas.getContext('2d'); this.browseButtons = []; this.browseRevision = 0;
    this.thumbnails = new ThumbnailCache(() => { this.browseRevision++; });
    const shader = (type, code) => {
      const s = gl.createShader(type); this.shaders.push(s); gl.shaderSource(s, code); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s;
    };
    this.program = gl.createProgram();
    gl.attachShader(this.program, shader(gl.VERTEX_SHADER, `
      attribute vec3 position; attribute vec2 uv; uniform mat4 projection, view, model;
      varying vec2 textureUV;
      void main(){ textureUV=uv; gl_Position=projection*view*model*vec4(position,1.0); }`));
    gl.attachShader(this.program, shader(gl.FRAGMENT_SHADER, `
      precision mediump float; varying vec2 textureUV; uniform sampler2D picture;
      uniform vec4 color; uniform bool textured;
      void main(){ gl_FragColor=textured?texture2D(picture,textureUV):color; }`));
    gl.linkProgram(this.program);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(this.program));
    this.u = Object.fromEntries(['projection','view','model','picture','color','textured'].map(n => [n, gl.getUniformLocation(this.program, n)]));
    this.position = gl.getAttribLocation(this.program, 'position'); this.uv = gl.getAttribLocation(this.program, 'uv');
    this.buffer = gl.createBuffer();
    const makeTex = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.texture = makeTex();
    this.browseTexture = makeTex();
    this.captionTexture = makeTex();
  }
  recenter(pose) {
    this.anchor = anchorMatrix(pose);
    this.browseAnchor = browseAnchorMatrix(pose);
    this.captionAnchor = captionAnchorMatrix(pose);
  }
  setVisible(visible) {
    this.visible = visible; this.menu = false; this.menuPage = 0; this.presses.clear(); this.signature = null;
    for (const pointer of this.pointers.values()) pointer.hit = null;
  }
  isBrowseOpen() { return !!this.getState?.()?.browse?.open; }
  hit(matrix) {
    if (!this.visible) return null;
    if (this.isBrowseOpen()) {
      const p = panelIntersection(matrix, this.browseAnchor, BROWSE_PHYS_W, BROWSE_PHYS_H, BROWSE_WIDTH, BROWSE_HEIGHT);
      if (!p?.inside || p.x > BROWSE_WIDTH || p.y > BROWSE_HEIGHT) return null;
      const button = this.browseButtons.find(b => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h);
      return { ...p, surface: 'browse', id: button?.id || 'background', disabled: button?.disabled };
    }
    const p = panelIntersection(matrix, this.anchor);
    if (!p?.inside || p.y > this.panelHeight) return null;
    const button = this.buttons.find(b => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h);
    return { ...p, surface: 'panel', id: button?.id || 'background', disabled: button?.disabled,
      ratio: Math.max(0, Math.min(1, (p.x - 128) / 768)) };
  }
  input(type, source) {
    const hit = this.pointers.get(source)?.hit;
    if (type === 'selectstart') { this.presses.set(source, { hit, down: true }); return; }
    const press = this.presses.get(source);
    if (type === 'selectend') { if (press) press.down = false; return; }
    if (type !== 'select') return;
    this.presses.delete(source);
    if (!press) return;
    if (press.hit?.disabled) return;
    if (press.hit?.id === 'seek') {
      const st = this.getState();
      const start = Number.isFinite(st.seekStart) ? st.seekStart : 0;
      const end = Number.isFinite(st.seekEnd) ? st.seekEnd : st.duration;
      if (!st.busy && st.seekable !== false && Number.isFinite(end) && end > start) {
        this.action('seek', start + (hit?.ratio ?? press.hit.ratio) * (end - start));
      }
    } else if (hit?.id === press.hit?.id) {
      if (!hit) {
        if (this.isBrowseOpen()) this.action('browse-close');
        else this.setVisible(!this.visible);
      } else if (!hit.disabled && hit.id !== 'background') {
        if (hit.id === 'hide-ui') this.setVisible(false);
        else if (hit.id === 'quality') { this.menu = this.menu === 'quality' ? false : 'quality'; this.menuPage = 0; }
        else if (hit.id === 'captions') { this.menu = this.menu === 'captions' ? false : 'captions'; this.menuPage = 0; }
        else if (hit.id === 'projection') { this.menu = this.menu === 'projection' ? false : 'projection'; }
        else if (hit.id === 'speed') { this.menu = this.menu === 'speed' ? false : 'speed'; }
        else if (hit.id === 'audio') { this.menu = this.menu === 'audio' ? false : 'audio'; }
        else if (hit.id === 'menu-back' || hit.id === 'quality-back') this.menu = false;
        else if (hit.id === 'quality-next' || hit.id === 'captions-next') this.menuPage++;
        else if (hit.id === 'quality-previous' || hit.id === 'captions-previous') this.menuPage = Math.max(0, this.menuPage - 1);
        else if (hit.id.startsWith('quality:')) this.action('quality', Number(hit.id.split(':')[1]));
        else if (hit.id.startsWith('caption:')) { this.action('caption', hit.id.slice(8)); this.menu = false; }
        else if (hit.id.startsWith('projection:')) { this.action('projection', hit.id.slice(11)); this.menu = false; }
        else if (hit.id.startsWith('speed:')) { this.action('speed', Number(hit.id.split(':')[1])); this.menu = false; }
        else if (hit.id === 'vol-down') this.action('volume', -0.1);
        else if (hit.id === 'vol-up') this.action('volume', 0.1);
        else if (hit.id === 'zoom-out') this.action('zoom', -0.15);
        else if (hit.id === 'zoom-in') this.action('zoom', 0.15);
        else if (hit.id.startsWith('tab:')) this.action('browse-tab', hit.id.slice(4));
        else if (hit.id.startsWith('subtab:')) this.action('browse-subtab', hit.id.slice(7));
        else if (hit.id.startsWith('card-author:')) this.action('browse-card-author', Number(hit.id.slice(12)));
        else if (hit.id.startsWith('card:')) this.action('browse-card', Number(hit.id.slice(5)));
        else this.action(hit.id);
      }
    }
  }
  update(frame, space, sources, now) {
    const state = this.getState();
    if (state.error && state.error !== this.lastError) this.setVisible(true);
    else if (state.busy && !this.wasBusy && !this.visible) this.setVisible(true);
    this.lastError = state.error; this.wasBusy = state.busy;
    const live = new Set(sources);
    for (const source of this.pointers.keys()) if (!live.has(source)) {
      this.pointers.delete(source); this.presses.delete(source); this.sticks.delete(source); this.vSticks.delete(source);
    }
    const browseOpen = !!state.browse?.open;
    for (const source of sources) {
      const ray = frame.getPose(source.targetRaySpace, space);
      const grip = source.gripSpace && frame.getPose(source.gripSpace, space);
      if (!ray) { this.pointers.delete(source); this.presses.delete(source); continue; }
      const hit = this.hit(ray.transform.matrix);
      this.pointers.set(source, { ray: ray.transform.matrix, grip: grip?.transform.matrix, hit });
      const press = this.presses.get(source);
      if (press?.down && press.hit?.id === 'seek' && hit) press.hit.ratio = hit.ratio;
      if (source.gamepad?.mapping === 'xr-standard' && source.gamepad.axes.length >= 4) {
        const next = thumbstickDirection(source.gamepad.axes, this.sticks.get(source) || false);
        this.sticks.set(source, next.latched);
        if (next.step) {
          if (browseOpen) this.action(next.step > 0 ? 'browse-next' : 'browse-prev');
          else this.action(source.handedness === 'right' ? 'turn' : 'skip',
            source.handedness === 'right' ? Math.sign(next.step) * 30 : next.step);
        }
        const vNext = thumbstickVertical(source.gamepad.axes, this.vSticks.get(source) || false);
        this.vSticks.set(source, vNext.latched);
        if (vNext.step) {
          if (browseOpen) this.action(vNext.step < 0 ? 'browse-next' : 'browse-prev');
          else if (source.handedness === 'left') this.action('volume', vNext.step * 0.1);
          else if (source.handedness === 'right' && state.cinema) this.action('zoom', vNext.step * 0.15);
        }
      }
    }
    if (!browseOpen) this.paintCaptions(state.captionText || '');
    if (this.visible) {
      if (browseOpen) this.paintBrowseBoard(now, state.browse);
      else this.paint(now);
    }
  }
  paintCaptions(text) {
    if (!this.captionCtx || text === this.captionSignature) return;
    this.captionSignature = text;
    this.hasCaptions = paintCaptions(this.captionCtx, text);
    if (!this.hasCaptions) return;
    const gl = this.gl; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.captionTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.captionCanvas);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  paint(now) {
    const state = this.getState();
    const hovered = [...this.pointers.values()].map(p => p.hit?.id);
    const pressed = [...this.presses.values()].filter(p => p.down).map(p => p.hit?.id);
    const dragRatio = [...this.presses.values()].find(p => p.down && p.hit?.id === 'seek')?.hit.ratio;
    const hoverRatio = [...this.pointers.values()].find(p => p.hit?.id === 'seek')?.hit.ratio;
    const activeMenu = this.menu === true ? 'quality' : this.menu;
    if (activeMenu === 'captions') {
      const count = state.captionTracks?.length || 0, size = captionPageSize(count);
      this.menuPage = Math.min(this.menuPage, Math.max(0, Math.ceil(count / size) - 1));
    } else {
      const count = state.qualities?.length || 0, size = qualityPageSize(count);
      this.menuPage = Math.min(this.menuPage, Math.max(0, Math.ceil(count / size) - 1));
    }
    const step = ratio => ratio == null ? null : Math.round(ratio * 384);
    const spin = state.busy ? Math.floor(now / 66) : 0;
    const signature = JSON.stringify([state.title,state.author,state.channelId,state.status,state.busy,state.error,state.paused,state.quality,state.requestedQuality,state.qualities,
      state.layout,state.projectionMode,state.captionTrackId,state.captionTracks?.length,state.chapters?.length,
      state.spatialAudio,state.spatialAudioSupported,
      state.muted,Math.round((state.volume ?? 1)*100),state.playbackRate,state.cinema,Math.round((state.cinemaScale ?? 1)*100),
      state.isLive,state.seekable,state.atLiveHead,Math.floor(state.seekStart || 0),Math.floor(state.seekEnd || 0),
      Math.floor(state.time || 0),Math.floor(state.duration || 0),this.menu,this.menuPage,hovered,pressed,step(dragRatio),step(hoverRatio),spin]);
    if (signature === this.signature && now - this.paintedAt < 250) return;
    this.signature = signature; this.paintedAt = now;
    this.buttons = paintPanel(this.ctx,state,{hovered,pressed,dragRatio,hoverRatio,menu:this.menu,menuPage:this.menuPage,now});
    const gl = this.gl; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D,this.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,this.canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  paintBrowseBoard(now, browse) {
    const hovered = [...this.pointers.values()].map(p => p.hit?.id);
    const pressed = [...this.presses.values()].filter(p => p.down).map(p => p.hit?.id);
    const dots = browse.loading ? Math.floor(now / 350) : 0;
    const sig = JSON.stringify([browse.tab, browse.heading, browse.channelId, browse.authorLabel, browse.activePlaylistId,
      browse.page, browse.loading, browse.error, browse.notice, browse.continuation, browse.currentVideoId,
      browse.subTabs, browse.items?.length, browse.version, this.browseRevision, hovered, pressed, dots]);
    if (sig === this.browseSignature && now - (this.browsePaintedAt || 0) < 250) return;
    this.browseSignature = sig; this.browsePaintedAt = now;
    this.browseButtons = paintBrowse(this.browseCtx, browse, { hovered, pressed, thumbnails: this.thumbnails, now });
    const gl = this.gl; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.browseTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.browseCanvas);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  draw(view, viewport) {
    const gl = this.gl, u = this.u;
    const browseOpen = this.isBrowseOpen();
    gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height); gl.useProgram(this.program);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
    gl.uniformMatrix4fv(u.projection, false, view.projectionMatrix); gl.uniformMatrix4fv(u.view, false, view.transform.inverse.matrix);
    const draw = (data, model, mode, color, textured = false) => {
      gl.uniformMatrix4fv(u.model, false, model); gl.uniform4fv(u.color, color); gl.uniform1i(u.textured, textured);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(this.position); gl.vertexAttribPointer(this.position, 3, gl.FLOAT, false, 20, 0);
      gl.enableVertexAttribArray(this.uv); gl.vertexAttribPointer(this.uv, 2, gl.FLOAT, false, 20, 12);
      gl.drawArrays(mode, 0, data.length / 5);
    };
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.picture, 0);
    if (this.hasCaptions && !browseOpen) {
      gl.bindTexture(gl.TEXTURE_2D, this.captionTexture);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      draw(captionQuad, this.captionAnchor, gl.TRIANGLES, [1,1,1,1], true);
      gl.disable(gl.BLEND);
    }
    if (this.visible) {
      gl.bindTexture(gl.TEXTURE_2D, browseOpen ? this.browseTexture : this.texture);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
      draw(browseOpen ? browseQuad : quad, browseOpen ? this.browseAnchor : this.anchor, gl.TRIANGLES, [1,1,1,1], true);
      gl.disable(gl.BLEND);
    }
    for (const [source, pointer] of this.pointers) {
      const color = source.handedness === 'left' ? [.25,.85,1,1] : [1,.8,.35,1];
      if (pointer.grip) {
        draw(body, pointer.grip, gl.TRIANGLES, [.035,.05,.07,1]);
        draw(outline, pointer.grip, gl.LINES, color);
      }
      if (!this.visible) continue;
      const start = transform(pointer.ray, [0,0,0]), end = transform(pointer.ray, [0,0,-(pointer.hit?.distance || 1.2)]);
      draw(vertices([start, end]), identity(), gl.LINES, color);
      if (pointer.hit) {
        const onBrowse = pointer.hit.surface === 'browse';
        const x = onBrowse
          ? (pointer.hit.x / BROWSE_WIDTH - .5) * BROWSE_PHYS_W
          : (pointer.hit.x / 1024 - .5) * 1.28;
        const y = onBrowse
          ? (.5 - pointer.hit.y / BROWSE_HEIGHT) * BROWSE_PHYS_H
          : (.5 - pointer.hit.y / PANEL_HEIGHT) * (halfHeight * 2);
        const anchor = onBrowse ? this.browseAnchor : this.anchor;
        const points = [];
        for (let i = 0; i < 24; i++) for (const a of [i, i + 1]) points.push([x + Math.cos(a * Math.PI / 12) * .008, y + Math.sin(a * Math.PI / 12) * .008, .002]);
        draw(vertices(points), anchor, gl.LINES, [1,1,1,1]);
      }
    }
  }
  dispose() {
    const gl = this.gl; gl.deleteBuffer(this.buffer); gl.deleteTexture(this.texture); gl.deleteTexture(this.browseTexture); gl.deleteTexture(this.captionTexture); gl.deleteProgram(this.program);
    for (const shader of this.shaders) gl.deleteShader(shader);
    this.thumbnails.clear();
    this.pointers.clear(); this.presses.clear(); this.sticks.clear(); this.vSticks.clear();
  }
}
