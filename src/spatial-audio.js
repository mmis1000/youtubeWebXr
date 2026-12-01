// WebAudio HRTF head-tracked spatializer for 360° / VR video elements.
// Lazily attached ONLY when the user opts in (default Off = zero audio processing).

const elementSources = new WeakMap();
const unattachableVideos = new WeakSet();

export function listenerVectors(pose, heading = 0, pitchOffset = 0) {
  const ch = Math.cos(-heading), sh = Math.sin(-heading);
  const cp = Math.cos(-pitchOffset), sp = Math.sin(-pitchOffset);
  const rotate = (x, y, z) => {
    const x1 = x * ch + z * sh;
    const z1 = -x * sh + z * ch;
    const y2 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    return [x1, y2, z2];
  };
  return {
    forward: rotate(-pose[8], -pose[9], -pose[10]),
    up: rotate(pose[4], pose[5], pose[6]),
  };
}

export class SpatialAudioRig {
  constructor(AudioContextImpl = typeof AudioContext !== 'undefined' ? AudioContext : null) {
    this.AudioContextImpl = AudioContextImpl;
    this.ctx = null;
    this.video = null;
    this.source = null;
    this.downmix = null;
    this.splitter = null;
    this.left = null;
    this.right = null;
    this.enabled = false;
  }

  get supported() {
    return typeof this.AudioContextImpl === 'function';
  }

  attach(video) {
    if (!video || !this.supported || unattachableVideos.has(video)) return false;
    if (this.video === video && this.source) return true;
    this.disconnect();
    try {
      if (!this.ctx || this.ctx.state === 'closed') {
        this.ctx = new this.AudioContextImpl();
      }
      let entry = elementSources.get(video);
      if (!entry || entry.ctx !== this.ctx) {
        // If the video was previously bound to another AudioContext, reuse that context.
        if (entry && entry.ctx.state !== 'closed') {
          this.ctx = entry.ctx;
        } else {
          entry = { ctx: this.ctx, source: this.ctx.createMediaElementSource(video) };
          elementSources.set(video, entry);
        }
      }
      this.video = video;
      this.source = entry.source;
      // Downmix 5.1 / upmix mono cleanly to speaker stereo before splitting into L/R HRTF panners.
      if (typeof this.ctx.createGain === 'function') {
        this.downmix = this.ctx.createGain();
        this.downmix.channelCount = 2;
        this.downmix.channelCountMode = 'explicit';
        this.downmix.channelInterpretation = 'speakers';
      } else {
        this.downmix = null;
      }
      this.splitter = this.ctx.createChannelSplitter(2);
      const makePanner = (x, y, z) => {
        const p = this.ctx.createPanner();
        p.panningModel = 'HRTF';
        p.distanceModel = 'inverse';
        p.refDistance = 1;
        p.maxDistance = 100;
        p.rolloffFactor = 0;
        if (p.positionX) {
          p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z;
        } else if (typeof p.setPosition === 'function') {
          p.setPosition(x, y, z);
        }
        return p;
      };
      this.left = makePanner(-1, 0, -1);
      this.right = makePanner(1, 0, -1);
      this.applyRouting();
      return true;
    } catch {
      unattachableVideos.add(video);
      this.video = null; this.source = null; this.downmix = null; this.splitter = null; this.left = null; this.right = null;
      return false;
    }
  }

  setEnabled(enable, video = this.video) {
    if (enable) {
      if (!this.attach(video)) { this.enabled = false; return false; }
      this.enabled = true;
      this.ctx?.resume?.().catch(() => {});
      this.applyRouting();
    } else {
      this.enabled = false;
      if (this.source) {
        this.resetOrientation();
        this.applyRouting();
      }
    }
    return this.enabled;
  }

  applyRouting() {
    if (!this.source || !this.ctx) return;
    try { this.source.disconnect(); } catch {}
    try { this.downmix?.disconnect(); } catch {}
    try { this.splitter?.disconnect(); } catch {}
    try { this.left?.disconnect(); } catch {}
    try { this.right?.disconnect(); } catch {}
    if (this.enabled && this.splitter && this.left && this.right) {
      if (this.downmix) {
        this.source.connect(this.downmix);
        this.downmix.connect(this.splitter);
      } else {
        this.source.connect(this.splitter);
      }
      this.splitter.connect(this.left, 0);
      this.splitter.connect(this.right, 1);
      this.left.connect(this.ctx.destination);
      this.right.connect(this.ctx.destination);
    } else {
      this.source.connect(this.ctx.destination);
    }
  }

  updateOrientation(pose, heading = 0, pitchOffset = 0) {
    if (!this.enabled || !this.ctx?.listener) return;
    const { forward, up } = listenerVectors(pose, heading, pitchOffset);
    const l = this.ctx.listener;
    if (l.forwardX) {
      l.forwardX.value = forward[0]; l.forwardY.value = forward[1]; l.forwardZ.value = forward[2];
      l.upX.value = up[0]; l.upY.value = up[1]; l.upZ.value = up[2];
    } else if (typeof l.setOrientation === 'function') {
      l.setOrientation(forward[0], forward[1], forward[2], up[0], up[1], up[2]);
    }
  }

  resetOrientation() {
    const l = this.ctx?.listener;
    if (!l) return;
    if (l.forwardX) {
      l.forwardX.value = 0; l.forwardY.value = 0; l.forwardZ.value = -1;
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
    } else if (typeof l.setOrientation === 'function') {
      l.setOrientation(0, 0, -1, 0, 1, 0);
    }
  }

  disconnect() {
    if (this.source && this.ctx) {
      this.enabled = false;
      this.resetOrientation();
      this.applyRouting();
    }
    this.video = null;
    this.source = null;
    this.downmix = null;
    this.splitter = null;
    this.left = null;
    this.right = null;
  }
}
