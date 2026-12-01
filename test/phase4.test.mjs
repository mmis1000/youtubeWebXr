import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractCaptionTracks, isAllowedCaptionUrl, parseJson3Captions,
  activeCaptionText, fetchCaptionTrack, matchPlayerCaptionTrack
} from '../src/captions.js';
import {
  extractChapters, extractChaptersFromDescription, chapterAt, parseTimestampSeconds
} from '../src/chapters.js';
import { captionAnchorMatrix, sphericalAngles, identity } from '../src/xr-math.js';
import { SpatialAudioRig, listenerVectors } from '../src/spatial-audio.js';

test('extractCaptionTracks, parseJson3Captions, activeCaptionText, and fetchCaptionTrack work end-to-end', async () => {
  const pr = {
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [
          { vssId: '.en', languageCode: 'en', name: { simpleText: 'English' }, baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en' },
          { vssId: 'a.ja', languageCode: 'ja', kind: 'asr', name: { runs: [{ text: 'Japanese (auto)' }] }, baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=ja' },
          { vssId: '.en', languageCode: 'en', name: { simpleText: 'Duplicate' }, baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en' },
        ]
      }
    }
  };
  const tracks = extractCaptionTracks(pr);
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].id, '.en');
  assert.equal(tracks[0].label, 'English');
  assert.equal(tracks[0].isAuto, false);
  assert.equal(tracks[1].id, 'a.ja');
  assert.equal(tracks[1].label, 'Japanese (auto)');
  assert.equal(tracks[1].isAuto, true);

  assert.equal(isAllowedCaptionUrl('https://www.youtube.com/api/timedtext?v=abc'), true);
  assert.equal(isAllowedCaptionUrl('https://evil.example.com/timedtext'), false);
  assert.equal(isAllowedCaptionUrl('http://www.youtube.com/api/timedtext'), false);

  const json3 = {
    events: [
      { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: 'Hello ' }, { utf8: 'world!' }] },
      { tStartMs: 1500, dDurationMs: 2000, aAppend: 1, segs: [{ utf8: 'Second line' }] },
      { tStartMs: 5000, dDurationMs: 2000, segs: [{ utf8: '  Later   cue  ' }] },
    ]
  };
  const cues = parseJson3Captions(json3);
  assert.equal(cues.length, 3);
  assert.equal(activeCaptionText(cues, 0.5), '');
  assert.equal(activeCaptionText(cues, 1.2), 'Hello world!');
  assert.equal(activeCaptionText(cues, 2.0), 'Hello world!\nSecond line');
  assert.equal(activeCaptionText(cues, 5.5), 'Later cue');
  assert.equal(activeCaptionText(cues, 8.0), '');

  let fetchedUrl = '';
  const fetched = await fetchCaptionTrack(tracks[0], async url => {
    fetchedUrl = url;
    return { ok: true, text: async () => JSON.stringify(json3) };
  });
  assert.ok(fetchedUrl.includes('fmt=json3'));
  assert.equal(fetched.length, 3);

  const emptyFetched = await fetchCaptionTrack(tracks[0], async () => ({ ok: true, text: async () => '' }));
  assert.deepEqual(emptyFetched, []);
});

test('extractChapters parses structured markers, engagementPanels, and description timestamps', () => {
  assert.equal(parseTimestampSeconds('01:02:03'), 3723);
  assert.equal(parseTimestampSeconds('04:15'), 255);
  assert.equal(parseTimestampSeconds('bad'), null);

  const structured = extractChapters({
    playerOverlays: {
      playerOverlayRenderer: {
        decoratedPlayerBarRenderer: {
          decoratedPlayerBarRenderer: {
            playerBar: {
              multiMarkersPlayerBarRenderer: {
                markersMap: [{
                  key: 'DESCRIPTION_CHAPTERS',
                  value: {
                    chapters: [
                      { chapterRenderer: { title: { simpleText: 'Intro' }, timeRangeStartMillis: 0 } },
                      { chapterRenderer: { title: { simpleText: 'Main Demo' }, timeRangeStartMillis: 65000 } },
                      { chapterRenderer: { title: { simpleText: 'Outro' }, timeRangeStartMillis: 180000 } },
                    ]
                  }
                }]
              }
            }
          }
        }
      }
    }
  }, '', 240);
  assert.equal(structured.length, 3);
  assert.equal(chapterAt(structured, 10)?.title, 'Intro');
  assert.equal(chapterAt(structured, 65)?.title, 'Main Demo');
  assert.equal(chapterAt(structured, 200)?.title, 'Outro');

  const fromDesc = extractChaptersFromDescription('0:00 Start\n1:30 Middle part\n02:45 - Ending', 200);
  assert.equal(fromDesc.length, 3);
  assert.equal(fromDesc[1].start, 90);
  assert.equal(fromDesc[2].title, 'Ending');

  // Reject non-chapter random timestamps that do not start near 0:00
  const nonChapter = extractChaptersFromDescription('5:00 Random highlight\n8:00 Another', 600);
  assert.equal(nonChapter.length, 0);
});

test('captionAnchorMatrix and sphericalAngles compute upright and rotated orientations cleanly', () => {
  const idMat = identity();
  const cap = captionAnchorMatrix(idMat);
  assert.ok(Math.abs(cap[12]) < 1e-5);
  assert.ok(cap[13] < -0.3 && cap[13] > -0.4, 'caption quad sits comfortably below eye center');
  assert.ok(cap[14] < -1.7 && cap[14] > -1.8, 'caption quad sits at ~1.75m distance');

  // Neutral gaze should yield ~0 yaw, pitch, roll
  const neutral = sphericalAngles(idMat, 0, 0);
  assert.ok(Math.abs(neutral.yaw) < 1e-4);
  assert.ok(Math.abs(neutral.pitch) < 1e-4);
  assert.ok(Math.abs(neutral.roll) < 1e-4);

  // Turning head 90 degrees left around Y: Ry(+90deg)
  const left90 = new Float32Array([
    0, 0, -1, 0,
    0, 1,  0, 0,
    1, 0,  0, 0,
    0, 0,  0, 1,
  ]);
  const turned = sphericalAngles(left90, 0, 0);
  assert.ok(Math.abs(turned.yaw - 90) < 1e-3, `expected yaw ~90, got ${turned.yaw}`);
  assert.ok(Math.abs(turned.pitch) < 1e-3);

  // Recentering to heading = +90deg should zero out the relative yaw
  const recentered = sphericalAngles(left90, Math.PI / 2, 0);
  assert.ok(Math.abs(recentered.yaw) < 1e-3, `expected recentered yaw ~0, got ${recentered.yaw}`);
});

test('SpatialAudioRig routes HRTF panners when enabled, bypasses when disabled, and rotates listener vectors', () => {
  const vecs = listenerVectors(identity(), 0, 0);
  assert.deepEqual(vecs.forward.map(n => Math.round(n) || 0), [0, 0, -1]);
  assert.deepEqual(vecs.up.map(n => Math.round(n) || 0), [0, 1, 0]);

  const connections = [];
  const makeNode = name => ({
    name,
    connect(target, outIdx) { connections.push([name, target.name || 'dest', outIdx]); },
    disconnect() { connections.push([name, 'disconnect']); },
    positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 },
  });
  let createdSources = 0;
  class FakeAudioContext {
    constructor() {
      this.state = 'running';
      this.destination = { name: 'dest' };
      this.listener = {
        forwardX: { value: 0 }, forwardY: { value: 0 }, forwardZ: { value: -1 },
        upX: { value: 0 }, upY: { value: 1 }, upZ: { value: 0 },
      };
    }
    resume() { return Promise.resolve(); }
    createMediaElementSource() { createdSources++; return makeNode('source'); }
    createChannelSplitter() { return makeNode('splitter'); }
    createPanner() { return makeNode('panner'); }
  }

  const video = {};
  const rig = new SpatialAudioRig(FakeAudioContext);
  assert.equal(rig.supported, true);
  assert.equal(rig.enabled, false);
  assert.equal(createdSources, 0);

  // Enable -> attaches once and connects source -> splitter -> panners -> dest
  assert.equal(rig.setEnabled(true, video), true);
  assert.equal(createdSources, 1);
  assert.ok(connections.some(([a, b]) => a === 'source' && b === 'splitter'));
  assert.ok(connections.some(([a, b]) => a === 'panner' && b === 'dest'));

  // Orientation update rotates listener
  const left90 = new Float32Array([0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
  rig.updateOrientation(left90, 0, 0);
  assert.ok(Math.abs(rig.ctx.listener.forwardX.value + 1) < 1e-4);

  // Disable -> bypasses directly source -> dest and resets listener
  connections.length = 0;
  assert.equal(rig.setEnabled(false), false);
  assert.ok(connections.some(([a, b]) => a === 'source' && b === 'dest'));
  assert.equal(rig.ctx.listener.forwardZ.value, -1);

  // Re-enable on same video reuses WeakMap source without creating a second MediaElementSource
  assert.equal(rig.setEnabled(true, video), true);
  assert.equal(createdSources, 1);
});

test('matchPlayerCaptionTrack preserves kind=asr for auto-generated captions', () => {
  const mp = {
    getOption: () => [
      { languageCode: 'en', kind: '', vss_id: '.en' },
      { languageCode: 'en', kind: 'asr', vss_id: 'a.en' },
    ]
  };
  const asr = matchPlayerCaptionTrack(mp, { id: 'a.en', lang: 'en', isAuto: true });
  assert.equal(asr.kind, 'asr');
  assert.equal(asr.vss_id, 'a.en');

  const fallback = matchPlayerCaptionTrack(null, { id: 'a.ja', lang: 'ja', isAuto: true });
  assert.deepEqual(fallback, { languageCode: 'ja', kind: 'asr', vss_id: 'a.ja' });
});
