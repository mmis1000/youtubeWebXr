import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCookie, buildAuthHeader, isSignedIn, formatUpcomingDate,
  extractBrowseItems, extractChannelTabs, extractChannelHeader,
  fetchAuthorView, fetchSubscriptions, fetchHistory, fetchPlaylistsHub, fetchContinuation
} from '../src/browse.js';
import { browseAnchorMatrix, panelIntersection, identity, seekTarget } from '../src/xr-math.js';
import { BROWSE_WIDTH, BROWSE_HEIGHT } from '../src/xr-browse.js';
import { parsePlayerQualities, parseCurrentPlayerQuality, computeTimelineState } from '../src/player-state.js';

test('parseCookie and buildAuthHeader generate valid SAPISIDHASH headers', async () => {
  const cookie = 'PREF=tz=Asia.Taipei; SAPISID=abc123; __Secure-1PAPISID=def456; __Secure-3PAPISID=ghi789';
  assert.equal(parseCookie(cookie, 'SAPISID'), 'abc123');
  assert.equal(isSignedIn(cookie), true);
  assert.equal(isSignedIn('PREF=1'), false);
  const auth = await buildAuthHeader('https://www.youtube.com', cookie, 1700000000);
  assert.match(auth, /^SAPISIDHASH 1700000000_[0-9a-f]{40} SAPISID1PHASH 1700000000_[0-9a-f]{40} SAPISID3PHASH 1700000000_[0-9a-f]{40}$/);
  assert.equal(await buildAuthHeader('https://www.youtube.com', 'PREF=1', 1700000000), '');
});

test('extractBrowseItems parses classic renderers, modern lockupViewModels, playlists, and continuations', () => {
  const payload = {
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [{
          tabRenderer: {
            content: {
              richGridRenderer: {
                contents: [
                  {
                    richItemRenderer: {
                      content: {
                        videoRenderer: {
                          videoId: 'dQw4w9WgXcQ',
                          title: { runs: [{ text: 'Classic Video' }] },
                          ownerText: { runs: [{ text: 'Author A', navigationEndpoint: { browseEndpoint: { browseId: 'UCaaaaaaaaaaa' } } }] },
                          lengthText: { simpleText: '3:33' },
                          thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 42 } }]
                        }
                      }
                    }
                  },
                  {
                    richItemRenderer: {
                      content: {
                        lockupViewModel: {
                          contentId: 'NIO-zSgWkgQ',
                          contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                          metadata: {
                            lockupMetadataViewModel: {
                              title: { content: 'Modern Lockup 8K' },
                              image: { decoratedAvatarViewModel: { rendererContext: { commandContext: { onTap: { innertubeCommand: { browseEndpoint: { browseId: 'UCbbbbbbbbbbb' } } } } } } },
                              metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'Author B' } }, { text: { content: '10K views' } }] }] } }
                            }
                          },
                          contentImage: {
                            thumbnailViewModel: {
                              image: { sources: [{ url: 'https://i.ytimg.com/vi/NIO-zSgWkgQ/hqdefault.jpg', width: 480 }] },
                              overlays: [
                                { thumbnailOverlayBadgeViewModel: { thumbnailBadges: [{ thumbnailBadgeViewModel: { text: '8:00' } }] } },
                                { thumbnailBottomOverlayViewModel: { progressBar: { thumbnailOverlayProgressBarViewModel: { startPercent: 75 } } } }
                              ]
                            }
                          }
                        }
                      }
                    }
                  },
                  {
                    richItemRenderer: {
                      content: {
                        lockupViewModel: {
                          contentId: 'PL1234567890',
                          contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
                          metadata: { lockupMetadataViewModel: { title: { content: 'VR Favorites' } } },
                          contentImage: {
                            collectionThumbnailViewModel: {
                              primaryThumbnail: {
                                thumbnailViewModel: {
                                  image: { sources: [{ url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg', width: 320 }] },
                                  overlays: [{ thumbnailOverlayBadgeViewModel: { thumbnailBadges: [{ thumbnailBadgeViewModel: { text: '12 videos' } }] } }]
                                }
                              }
                            }
                          }
                        }
                      }
                    }
                  },
                  {
                    continuationItemRenderer: {
                      continuationEndpoint: { continuationCommand: { token: 'NEXT_PAGE_TOKEN' } }
                    }
                  }
                ]
              }
            }
          }
        }]
      }
    }
  };
  const { items, continuation } = extractBrowseItems(payload);
  assert.equal(items.length, 3);
  assert.equal(items[0].videoId, 'dQw4w9WgXcQ');
  assert.equal(items[0].channelId, 'UCaaaaaaaaaaa');
  assert.equal(items[0].resumePercent, 42);
  assert.equal(items[1].videoId, 'NIO-zSgWkgQ');
  assert.equal(items[1].author, 'Author B');
  assert.equal(items[1].channelId, 'UCbbbbbbbbbbb');
  assert.equal(items[1].resumePercent, 75);
  assert.equal(items[2].kind, 'playlist');
  assert.equal(items[2].playlistId, 'PL1234567890');
  assert.equal(continuation, 'NEXT_PAGE_TOKEN');
});

test('extractChannelTabs, extractChannelHeader, and fetchAuthorView jump to Videos tab dynamically', async () => {
  const calls = [];
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (!body.params) {
      return {
        ok: true,
        json: async () => ({
          header: { pageHeaderRenderer: { pageTitle: 'Test Creator' } },
          metadata: { channelMetadataRenderer: { externalId: 'UCtest1234567' } },
          contents: {
            twoColumnBrowseResultsRenderer: {
              tabs: [
                { tabRenderer: { title: '首頁', selected: true, endpoint: { commandMetadata: { webCommandMetadata: { url: '/@test/featured' } }, browseEndpoint: { params: 'HOME' } } } },
                { tabRenderer: { title: '影片', selected: false, endpoint: { commandMetadata: { webCommandMetadata: { url: '/@test/videos' } }, browseEndpoint: { params: 'VIDEOS_PARAM' } } } },
                { tabRenderer: { title: '播放清單', selected: false, endpoint: { commandMetadata: { webCommandMetadata: { url: '/@test/playlists' } }, browseEndpoint: { params: 'PLAYLISTS_PARAM' } } } }
              ]
            }
          }
        })
      };
    }
    return {
      ok: true,
      json: async () => ({
        header: { pageHeaderRenderer: { pageTitle: 'Test Creator' } },
        contents: {
          twoColumnBrowseResultsRenderer: {
            tabs: [
              { tabRenderer: { title: '影片', selected: true, endpoint: { commandMetadata: { webCommandMetadata: { url: '/@test/videos' } }, browseEndpoint: { params: 'VIDEOS_PARAM' } },
                content: { richGridRenderer: { contents: [{ richItemRenderer: { content: { videoRenderer: { videoId: 'abcdefghijk', title: { simpleText: 'Upload 1' } } } } }] } } } },
              { tabRenderer: { title: '播放清單', selected: false, endpoint: { commandMetadata: { webCommandMetadata: { url: '/@test/playlists' } }, browseEndpoint: { params: 'PLAYLISTS_PARAM' } } } }
            ]
          }
        }
      })
    };
  };
  const res = await fetchAuthorView('UCtest1234567', '', new AbortController().signal, { fetchFn: fakeFetch, cookieString: '' });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].params, 'VIDEOS_PARAM');
  assert.equal(res.title, 'Test Creator');
  assert.equal(res.tabs.length, 2);
  assert.equal(res.items[0].videoId, 'abcdefghijk');
  assert.equal(res.items[0].author, 'Test Creator');
});

test('signed-out Subscriptions, History, and PlaylistsHub return friendly notices without network errors', async () => {
  const sig = new AbortController().signal;
  const sub = await fetchSubscriptions(sig, { cookieString: '' });
  assert.match(sub.notice, /Sign in/);
  const hist = await fetchHistory(sig, { cookieString: '' });
  assert.match(hist.notice, /Sign in/);
  const hub = await fetchPlaylistsHub('PLactive', sig, { cookieString: '' });
  assert.equal(hub.items.length, 1);
  assert.equal(hub.items[0].playlistId, 'PLactive');
  const cont = await fetchContinuation('', sig);
  assert.deepEqual(cont, { items: [], continuation: '' });
});

test('browseAnchorMatrix faces lying-down viewer and maps rays to 1600x960 board center', () => {
  const bedPitch = 75 * Math.PI / 180;
  const bedPose = identity();
  bedPose[5] = Math.cos(bedPitch); bedPose[6] = Math.sin(bedPitch);
  bedPose[9] = -Math.sin(bedPitch); bedPose[10] = Math.cos(bedPitch);
  bedPose[13] = 0.8;
  const board = browseAnchorMatrix(bedPose);
  assert.ok(board[13] > bedPose[13] + 1.5, `browse board floats overhead: y=${board[13]}`);
  const dx = board[12] - bedPose[12], dy = board[13] - bedPose[13], dz = board[14] - bedPose[14];
  const dist = Math.hypot(dx, dy, dz);
  const ray = identity();
  ray[8] = -dx / dist; ray[9] = -dy / dist; ray[10] = -dz / dist;
  ray[12] = bedPose[12]; ray[13] = bedPose[13]; ray[14] = bedPose[14];
  const hit = panelIntersection(ray, board, 1.92, 1.92 * (BROWSE_HEIGHT / BROWSE_WIDTH), BROWSE_WIDTH, BROWSE_HEIGHT);
  assert.ok(hit && hit.inside && Math.abs(hit.x - BROWSE_WIDTH / 2) < 1e-3 && Math.abs(hit.y - BROWSE_HEIGHT / 2) < 1e-3);
});

test('parsePlayerQualities and parseCurrentPlayerQuality bridge YouTube player quality levels for flat cinema/live', () => {
  const mp = {
    getAvailableQualityData: () => [
      { quality: 'hd2160', qualityLabel: '2160p60', isPlayable: true },
      { quality: 'hd1080', qualityLabel: '1080p60', isPlayable: true },
      { quality: 'hd720', qualityLabel: '720p', isPlayable: true },
      { quality: 'hd1440', qualityLabel: '1440p', isPlayable: false },
      { quality: 'auto', qualityLabel: 'Auto', isPlayable: true }
    ],
    getPlaybackQuality: () => 'hd1080'
  };
  const { heights, byHeight } = parsePlayerQualities(mp);
  assert.deepEqual(heights, [720, 1080, 2160]);
  assert.equal(byHeight.get(2160), 'hd2160');
  assert.equal(parseCurrentPlayerQuality(mp, 818), 1080);
});

test('computeTimelineState distinguishes VOD, Live with DVR, and Live without DVR', () => {
  const ranges = (s, e) => ({ length: 1, start: () => s, end: () => e });
  // VOD
  const vod = computeTimelineState({ duration: 300, currentTime: 60, seekable: ranges(0, 300) }, { isLive: false });
  assert.deepEqual(vod, { isLive: false, seekable: true, seekStart: 0, seekEnd: 300, dvrEnabled: false, atLiveHead: false });

  // Live WITH DVR using YouTube's getProgressState() (ignores +3600s padded <video>.duration!)
  const liveDvr = computeTimelineState(
    { duration: 7784, currentTime: 4184, seekable: ranges(0, 7784) },
    { isLive: true, isLiveDvrEnabled: true },
    { isLive: true, allowLiveDvr: true },
    { allowSeeking: true, seekableStart: 0, seekableEnd: 4184, current: 4184, isAtLiveHead: true }
  );
  assert.deepEqual(liveDvr, { isLive: true, seekable: true, seekStart: 0, seekEnd: 4184, dvrEnabled: true, atLiveHead: true });
  assert.equal(seekTarget(5, -10, liveDvr.seekEnd, liveDvr.seekStart), 0);

  // Live WITHOUT DVR (allowSeeking: false, allowLiveDvr: false, padded +3600s duration)
  const liveNoDvr = computeTimelineState(
    { duration: 7890, currentTime: 4290, seekable: ranges(0, 7890) },
    { isLive: true, isLiveDvrEnabled: false },
    { isLive: true, allowLiveDvr: false },
    { allowSeeking: false, seekableStart: 0, seekableEnd: 4290, current: 4290, isAtLiveHead: true }
  );
  assert.equal(liveNoDvr.isLive, true);
  assert.equal(liveNoDvr.seekable, false);
  assert.equal(liveNoDvr.dvrEnabled, false);
  assert.equal(liveNoDvr.atLiveHead, true);
  assert.equal(liveNoDvr.seekEnd, 4290);
});

test('extractBrowseItems labels live and upcoming scheduled streams on thumbnails', () => {
  const scheduledEpoch = Math.floor(new Date(2026, 11, 5, 20, 30, 0).getTime() / 1000);
  assert.equal(formatUpcomingDate(scheduledEpoch), '2026/12/05 20:30');
  const payload = {
    contents: [
      {
        videoRenderer: {
          videoId: 'LiveNow0001',
          title: { simpleText: 'Localized Live Stream' },
          thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'LIVE', text: { simpleText: '直播中' } } }],
          badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW', label: '直播中' } }]
        }
      },
      {
        videoRenderer: {
          videoId: 'Upcoming001',
          title: { simpleText: 'Scheduled Stream' },
          upcomingEventData: { startTime: String(scheduledEpoch) },
          thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'UPCOMING', text: { simpleText: '即將直播' } } }]
        }
      },
      {
        lockupViewModel: {
          contentId: 'LockupLive1',
          contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
          metadata: { lockupMetadataViewModel: { title: { content: 'Lockup Live' } } },
          contentImage: {
            thumbnailViewModel: {
              overlays: [{
                thumbnailOverlayBadgeViewModel: {
                  thumbnailBadges: [{ thumbnailBadgeViewModel: { text: '直播中', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE' } }]
                }
              }]
            }
          }
        }
      },
      {
        lockupViewModel: {
          contentId: 'LockupUp001',
          contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
          metadata: {
            lockupMetadataViewModel: {
              title: { content: 'Lockup Upcoming' },
              metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'Ch' } }, { text: { content: 'Scheduled for 12/06/26, 9:00 PM' } }] }] } }
            }
          },
          contentImage: {
            thumbnailViewModel: {
              overlays: [{
                thumbnailOverlayBadgeViewModel: {
                  thumbnailBadges: [{ thumbnailBadgeViewModel: { text: 'UPCOMING', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_UPCOMING' } }]
                }
              }]
            }
          }
        }
      }
    ]
  };
  const { items } = extractBrowseItems(payload);
  assert.equal(items.length, 4);
  assert.equal(items[0].isLive, true);
  assert.equal(items[0].isUpcoming, false);
  assert.equal(items[0].duration, 'LIVE');

  assert.equal(items[1].isLive, false);
  assert.equal(items[1].isUpcoming, true);
  assert.equal(items[1].duration, 'LIVE 2026/12/05 20:30');

  assert.equal(items[2].isLive, true);
  assert.equal(items[2].duration, 'LIVE');

  assert.equal(items[3].isLive, false);
  assert.equal(items[3].isUpcoming, true);
  assert.equal(items[3].duration, 'Scheduled for 12/06/26, 9:00 PM');
});
