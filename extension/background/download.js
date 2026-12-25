// YouTube ve genel web siteleri için tarayıcı içi indirme yöneticisi, service worker tarafı.
// Harici araç olmadan YouTube, doğrudan MP4/WebM/MP3 ve HLS (.m3u8) akışlarını indirir.
import {
  MSG,
  extractYouTubeVideoId,
  formatDuration,
  parseGenericMediaCandidates,
  parseStreamsFromPlayerResponse,
  sanitizeFilename,
} from '../shared/download.js';
import { parseM3u8 } from '../shared/hls.js';

const MAX_JOBS = 10;
const MAX_SNIFFED_PER_TAB = 30;
const PLAYER_ENDPOINT = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

const CLIENTS = [
  {
    ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 15) gzip',
    client: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      androidSdkVersion: 35,
      osName: 'Android',
      osVersion: '15',
      hl: 'tr',
      gl: 'TR',
    },
  },
  {
    ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
    client: {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      hl: 'tr',
      gl: 'TR',
    },
  },
];

let jobs = [];
let pollTimer = null;
let nextDnrRuleId = 900100;
const downloadDnrRules = new Map(); // downloadId -> ruleId
const hlsJobs = new Map(); // hlsJobId -> config

// Sekme başına webRequest ile yakalanan medya istekleri (iframe ve HLS dahil)
const tabMedia = new Map(); // tabId -> Map<url, item>
const reqReferers = new Map(); // requestId -> referer

const SNIFF_URL_RE = /\.(m3u8|mp4|webm|m4v|mov|mp3|m4a)(?:$|[?#])/i;
const MAYBE_HLS_URL_RE = /(?:m3u8|master|playlist|hls|manifest)/i;
const IGNORE_URL_RE = /\.(ts|m4s|key|vtt|srt|css|js|woff|woff2|svg|ico)(?:$|[?#])/i;
const HLS_SNIFF_MAIN_ID = 'oa-hls-sniff-main';
const HLS_SNIFF_BRIDGE_ID = 'oa-hls-sniff-bridge';

export async function syncHlsSnifferScripts() {
  try {
    let granted = false;
    try {
      granted = await chrome.permissions.contains({ origins: ['*://*/*'] });
    } catch (_e) {}

    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: [HLS_SNIFF_MAIN_ID, HLS_SNIFF_BRIDGE_ID],
    });
    const have = new Set(existing.map((s) => s.id));

    if (!granted) {
      if (have.size > 0) {
        await chrome.scripting.unregisterContentScripts({ ids: [...have] });
      }
      return;
    }

    const toAdd = [];
    const excludeMatches = ['*://*.youtube.com/*', '*://*.twitch.tv/*', '*://*.kick.com/*'];
    if (!have.has(HLS_SNIFF_MAIN_ID)) {
      toAdd.push({
        id: HLS_SNIFF_MAIN_ID,
        js: ['content/hls-sniff.js'],
        matches: ['*://*/*'],
        excludeMatches,
        allFrames: true,
        world: 'MAIN',
        runAt: 'document_start',
      });
    }
    if (!have.has(HLS_SNIFF_BRIDGE_ID)) {
      toAdd.push({
        id: HLS_SNIFF_BRIDGE_ID,
        js: ['content/hls-bridge.js'],
        matches: ['*://*/*'],
        excludeMatches,
        allFrames: true,
        runAt: 'document_start',
      });
    }
    if (toAdd.length > 0) {
      await chrome.scripting.registerContentScripts(toAdd);
    }
  } catch (err) {
    console.warn('[only-audio] HLS yakalayıcı senkronlanamadı:', err);
  }
}

function fromExtensionPage(sender) {
  return sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
}

function broadcastState() {
  chrome.runtime.sendMessage({ type: MSG.EVENT, jobs }).catch(() => {});
}

function upsertJob(patch) {
  const idx = jobs.findIndex((j) => j.id === patch.id);
  if (idx >= 0) {
    jobs[idx] = { ...jobs[idx], ...patch };
  } else {
    jobs.unshift(patch);
    if (jobs.length > MAX_JOBS) jobs = jobs.slice(0, MAX_JOBS);
  }
  broadcastState();
}

function recordSniffedMedia(tabId, item) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  let map = tabMedia.get(tabId);
  if (!map) {
    map = new Map();
    tabMedia.set(tabId, map);
  }
  const prev = map.get(item.url);
  map.set(item.url, { ...(prev || {}), ...item, time: Date.now() });
  if (map.size > MAX_SNIFFED_PER_TAB) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

// ---- webRequest medya yakalayıcı (izin verilen sitelerde iframe + HLS dahil) ----

if (chrome.webRequest) {
  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      if (details.tabId < 0 || !details.url || IGNORE_URL_RE.test(details.url)) return;
      const refHeader = (details.requestHeaders || []).find((h) => h.name.toLowerCase() === 'referer');
      const referer = (refHeader && refHeader.value) || details.initiator || '';
      if (referer) {
        reqReferers.set(details.requestId, referer);
        if (reqReferers.size > 400) reqReferers.delete(reqReferers.keys().next().value);
      }
      if (SNIFF_URL_RE.test(details.url)) {
        const isHls = /\.m3u8(?:$|[?#])/i.test(details.url);
        recordSniffedMedia(details.tabId, {
          url: details.url,
          kind: isHls ? 'hls' : 'video',
          referer,
        });
      }
    },
    { urls: ['*://*/*'] },
    ['requestHeaders', 'extraHeaders'],
  );

  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      if (details.tabId < 0 || !details.url || IGNORE_URL_RE.test(details.url)) return;
      if (details.statusCode < 200 || details.statusCode >= 400) return;
      const headers = details.responseHeaders || [];
      const ctHeader = headers.find((h) => h.name.toLowerCase() === 'content-type');
      const clHeader = headers.find((h) => h.name.toLowerCase() === 'content-length');
      const ct = ctHeader ? String(ctHeader.value || '').split(';')[0].trim().toLowerCase() : '';
      const size = clHeader ? Number(clHeader.value) || 0 : 0;

      const isHls =
        ct === 'application/vnd.apple.mpegurl' ||
        ct === 'application/x-mpegurl' ||
        ct === 'audio/mpegurl' ||
        /\.m3u8(?:$|[?#])/i.test(details.url) ||
        (MAYBE_HLS_URL_RE.test(details.url) && (ct === 'text/plain' || ct === 'application/octet-stream'));
      const isVideo = ct.startsWith('video/') && !ct.includes('mp2t');
      const isAudio = ct.startsWith('audio/') && ct !== 'audio/mpegurl';

      if (isHls || isVideo || isAudio) {
        const referer = reqReferers.get(details.requestId) || details.initiator || '';
        recordSniffedMedia(details.tabId, {
          url: details.url,
          kind: isHls ? 'hls' : (isAudio ? 'audio' : 'video'),
          mimeType: ct,
          size,
          referer,
        });
      }
      reqReferers.delete(details.requestId);
    },
    { urls: ['*://*/*'] },
    ['responseHeaders'],
  );
}

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMedia.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) tabMedia.delete(tabId);
});

// ---- Geçici Referer DNR kuralı (korumalı video CDN'leri için) ----

async function addTempRefererRule(targetUrl, referer) {
  if (!referer || !targetUrl) return null;
  let targetHost;
  let refOrigin;
  try {
    targetHost = new URL(targetUrl).hostname;
    refOrigin = new URL(referer).origin;
  } catch (_e) {
    return null;
  }
  const id = nextDnrRuleId++;
  if (nextDnrRuleId > 900900) nextDnrRuleId = 900100;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      addRules: [
        {
          id,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Referer', operation: 'set', value: referer },
              { header: 'Origin', operation: 'set', value: refOrigin },
            ],
          },
          condition: {
            requestDomains: [targetHost],
            resourceTypes: ['xmlhttprequest', 'other', 'media'],
          },
        },
      ],
    });
    return id;
  } catch (_e) {
    return null;
  }
}

async function removeTempRefererRule(ruleId) {
  if (typeof ruleId !== 'number') return;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] });
  } catch (_e) {}
}

// ---- YouTube akış çözücü ----

async function addYouTubeApiRule(ua) {
  const id = nextDnrRuleId++;
  if (nextDnrRuleId > 900900) nextDnrRuleId = 900100;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      addRules: [
        {
          id,
          priority: 2,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Origin', operation: 'remove' },
              { header: 'Cookie', operation: 'remove' },
              { header: 'User-Agent', operation: 'set', value: ua },
            ],
          },
          condition: {
            urlFilter: '||www.youtube.com/youtubei/v1/player?prettyPrint=false',
            excludedInitiatorDomains: ['youtube.com'],
            resourceTypes: ['xmlhttprequest'],
          },
        },
      ],
    });
    return id;
  } catch (_e) {
    return null;
  }
}

async function fetchViaClient(videoId, entry) {
  const ruleId = await addYouTubeApiRule(entry.ua);
  try {
    const res = await fetch(PLAYER_ENDPOINT, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId, context: { client: entry.client } }),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (_e) {
    return null;
  } finally {
    await removeTempRefererRule(ruleId);
  }
}

async function readPlayerResponseFromTab(tabId, videoId) {
  if (typeof tabId !== 'number') return null;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [videoId],
      func: (expectedId) => {
        try {
          const player = document.getElementById('movie_player');
          if (player && typeof player.getPlayerResponse === 'function') {
            const pr = player.getPlayerResponse();
            if (pr && pr.videoDetails && pr.videoDetails.videoId === expectedId) {
              return { videoDetails: pr.videoDetails, streamingData: pr.streamingData };
            }
          }
          const init = window.ytInitialPlayerResponse;
          if (init && init.videoDetails && init.videoDetails.videoId === expectedId) {
            return { videoDetails: init.videoDetails, streamingData: init.streamingData };
          }
        } catch (_e) {}
        return null;
      },
    });
    return (results && results[0] && results[0].result) || null;
  } catch (_e) {
    return null;
  }
}

async function fetchStreams(videoId, tabId) {
  let merged = { isLive: false, title: '', audio: [], video: [] };

  for (const entry of CLIENTS) {
    const data = await fetchViaClient(videoId, entry);
    if (!data) continue;
    const parsed = parseStreamsFromPlayerResponse(data);
    if (parsed.isLive) {
      return { ok: true, isLive: true, title: parsed.title, audio: [], video: [] };
    }
    if (!merged.title && parsed.title) merged.title = parsed.title;
    if (merged.video.length === 0 && parsed.video.length > 0) merged.video = parsed.video;
    if (merged.audio.length === 0 && parsed.audio.length > 0) merged.audio = parsed.audio;
    if (merged.video.length > 0 && merged.audio.length > 0) break;
  }

  // Oturum gerektiren videolar için açık sekmeden dene (yalnız yukarıdaki istemciler boşsa)
  if (merged.video.length === 0 && merged.audio.length === 0 && typeof tabId === 'number') {
    const tabData = await readPlayerResponseFromTab(tabId, videoId);
    if (tabData) merged = parseStreamsFromPlayerResponse(tabData);
  }

  if (merged.isLive) {
    return { ok: true, isLive: true, title: merged.title, audio: [], video: [] };
  }
  if (merged.video.length === 0 && merged.audio.length === 0) {
    return {
      ok: false,
      error: 'Bu video için doğrudan indirilebilir akış bulunamadı (YouTube koruması veya oturum kısıtı olabilir).',
    };
  }
  return { ok: true, ...merged };
}

// ---- Genel site tarayıcı (DOM + iframe + webRequest + HLS kalite açılımı) ----

async function expandHlsList(hlsEntries) {
  const out = [];
  const seen = new Set();
  for (const entry of hlsEntries.slice(0, 6)) {
    const key = entry.url || ('inline-' + (entry.playlistText || '').length);
    if (seen.has(key)) continue;
    seen.add(key);

    let text = entry.playlistText || '';
    const baseUrl = /^https?:\/\//i.test(entry.url) ? entry.url : (entry.referer || '');

    if (!text && /^https?:\/\//i.test(entry.url)) {
      const ruleId = await addTempRefererRule(entry.url, entry.referer);
      try {
        const res = await fetch(entry.url);
        if (res.ok) text = await res.text();
      } catch (_e) {
      } finally {
        await removeTempRefererRule(ruleId);
      }
    }

    if (!text || !text.trimStart().startsWith('#EXTM3U')) continue;

    const parsed = parseM3u8(text, baseUrl);
    if (parsed.isMaster && parsed.variants.length > 0) {
      for (const v of parsed.variants) {
        if (seen.has(v.url)) continue;
        seen.add(v.url);
        out.push({
          id: 'hls-' + out.length,
          isHls: true,
          url: v.url,
          ext: 'ts',
          height: v.height,
          referer: entry.referer,
          label: v.label,
          shortTag: v.shortTag,
        });
      }
    } else if (!parsed.isMaster && parsed.segments.length > 0 && !parsed.unsupportedEncryption) {
      const dur = formatDuration(parsed.totalDuration);
      out.push({
        id: 'hls-' + out.length,
        isHls: true,
        url: baseUrl || entry.url,
        playlistText: entry.playlistText ? text : '',
        ext: parsed.ext,
        height: 0,
        referer: entry.referer,
        label: `HLS Akışı (${parsed.segments.length} parça${dur ? ' • ' + dur : ''})`,
        shortTag: 'HLS',
      });
    }
  }
  return out;
}

async function probePlayerCandidate(item) {
  if (!item || !item.url || !/^https?:\/\//i.test(item.url)) return null;
  if (/\.(mp4|webm|m4v|mov|ogv|mkv|mp3|m4a|ogg|wav)(?:$|[?#])/i.test(item.url)) return item;
  if (/\.m3u8(?:$|[?#])/i.test(item.url)) return { ...item, kind: 'hls' };

  const ruleId = await addTempRefererRule(item.url, item.referer);
  try {
    const res = await fetch(item.url);
    if (!res.ok) return null;
    const ct = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (ct === 'text/html' || ct === 'application/xhtml+xml') {
      if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
      return null;
    }
    if (ct.startsWith('video/') && !ct.includes('mp2t')) {
      if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
      return { ...item, kind: 'video', mimeType: ct };
    }
    if (ct.startsWith('audio/') && ct !== 'audio/mpegurl') {
      if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
      return { ...item, kind: 'audio', mimeType: ct };
    }
    // Metin/playlist veya gizlenmiş M3U8 olabilir
    const cl = Number(res.headers.get('content-length')) || 0;
    if (cl <= 512 * 1024) {
      const text = await res.text();
      if (text.trimStart().startsWith('#EXTM3U')) {
        return { ...item, kind: 'hls', playlistText: text.trimStart() };
      }
    } else if (res.body && typeof res.body.cancel === 'function') {
      res.body.cancel().catch(() => {});
    }
    return null;
  } catch (_e) {
    return null;
  } finally {
    await removeTempRefererRule(ruleId);
  }
}

async function scanPageMedia(tabId) {
  if (typeof tabId !== 'number') {
    return { ok: false, error: 'Geçersiz sekme.' };
  }
  const allItems = [];
  let title = '';

  // 1) webRequest ile yakalanan (iframe ve HLS dahil) medya kaynakları
  const sniffed = tabMedia.get(tabId);
  if (sniffed) {
    for (const item of sniffed.values()) allItems.push(item);
  }

  // 1b) Açık sekmede HLS yakalayıcı henüz enjekte edilmediyse (ör. izin yeni verildiyse) şimdi enjekte et
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', files: ['content/hls-sniff.js'] });
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/hls-bridge.js'] });
  } catch (_e) {}

  // 1c) JWPlayer / Video.js gibi gömülü oynatıcıların (DBX Pro dahil) bellekteki aktif kaynağını doğrudan oku
  try {
    const playerResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: 'MAIN',
      func: () => {
        const found = [];
        const ref = location.href;
        const pushUrl = (u) => {
          if (typeof u !== 'string' || !u) return;
          try {
            const abs = new URL(u, ref).toString();
            if (/^https?:\/\//i.test(abs)) {
              const isHls = /\.m3u8|master|playlist|hls/i.test(abs);
              found.push({ url: abs, kind: isHls ? 'hls' : 'video', referer: ref });
            }
          } catch (_e) {}
        };
        try {
          if (typeof window.jwplayer === 'function') {
            const p = window.jwplayer();
            if (p && typeof p.getPlaylist === 'function') {
              for (const item of p.getPlaylist() || []) {
                if (!item) continue;
                pushUrl(item.file);
                for (const s of item.sources || []) pushUrl(s && s.file);
                for (const s of item.allSources || []) pushUrl(s && s.file);
              }
            }
            if (p && typeof p.getPlaylistItem === 'function') {
              const cur = p.getPlaylistItem();
              if (cur) {
                pushUrl(cur.file);
                for (const s of cur.sources || []) pushUrl(s && s.file);
              }
            }
          }
        } catch (_e) {}
        try {
          if (window.videojs && typeof window.videojs.getAllPlayers === 'function') {
            for (const vp of window.videojs.getAllPlayers() || []) {
              if (!vp) continue;
              if (typeof vp.currentSrc === 'function') pushUrl(vp.currentSrc());
              if (typeof vp.currentSources === 'function') {
                for (const s of vp.currentSources() || []) pushUrl(s && s.src);
              }
            }
          }
        } catch (_e) {}
        return found;
      },
    });
    const rawPlayerItems = [];
    for (const r of Array.isArray(playerResults) ? playerResults : []) {
      if (r && Array.isArray(r.result)) rawPlayerItems.push(...r.result);
    }
    if (rawPlayerItems.length > 0) {
      const probed = await Promise.all(rawPlayerItems.slice(0, 8).map(probePlayerCandidate));
      for (const p of probed) {
        if (p) allItems.push(p);
      }
    }
  } catch (_e) {}

  // 2) Sayfa DOM / Shadow DOM / Performance kaynakları
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const out = [];
        const mediaRe = /\.(mp4|webm|m4v|mov|ogv|mkv|mp3|m4a|ogg|oga|wav|aac|flac|opus|m3u8|mpd)(?:$|[?#])/i;

        function collectFromRoot(root) {
          if (!root || typeof root.querySelectorAll !== 'function') return;
          for (const el of root.querySelectorAll('video, audio')) {
            const isAudio = el.tagName === 'AUDIO';
            const kind = isAudio ? 'audio' : 'video';
            const width = !isAudio && el.videoWidth ? el.videoWidth : 0;
            const height = !isAudio && el.videoHeight ? el.videoHeight : 0;
            const duration = Number.isFinite(el.duration) ? el.duration : 0;
            const poster = !isAudio && typeof el.poster === 'string' ? el.poster : '';

            if (el.currentSrc) {
              out.push({ url: el.currentSrc, kind, width, height, duration, poster, referer: location.href });
            }
            if (el.src && el.src !== el.currentSrc) {
              out.push({ url: el.src, kind, width, height, duration, poster, referer: location.href });
            }
            for (const srcEl of el.querySelectorAll('source[src]')) {
              out.push({
                url: srcEl.src,
                kind,
                mimeType: srcEl.type || '',
                width,
                height,
                duration,
                poster,
                referer: location.href,
              });
            }
          }
          for (const host of root.querySelectorAll('*')) {
            if (host.shadowRoot) collectFromRoot(host.shadowRoot);
          }
        }

        collectFromRoot(document);

        try {
          const entries = window.performance && typeof window.performance.getEntriesByType === 'function'
            ? window.performance.getEntriesByType('resource')
            : [];
          for (const entry of entries) {
            if (!entry || typeof entry.name !== 'string') continue;
            if (!mediaRe.test(entry.name)) continue;
            out.push({
              url: entry.name,
              kind: /\.m3u8(?:$|[?#])/i.test(entry.name) ? 'hls' : 'video',
              size: Number(entry.decodedBodySize) || Number(entry.encodedBodySize) || 0,
              referer: location.href,
            });
          }
        } catch (_e) {}

        return { title: document.title || '', items: out };
      },
    });

    for (const r of Array.isArray(results) ? results : []) {
      if (!r || !r.result) continue;
      if (!title && r.result.title) title = r.result.title;
      if (Array.isArray(r.result.items)) allItems.push(...r.result.items);
    }
  } catch (_e) {}

  const parsed = parseGenericMediaCandidates(allItems);
  const hlsStreams = parsed.hls.length > 0 ? await expandHlsList(parsed.hls) : [];
  const video = [...parsed.video, ...hlsStreams].sort((a, b) => (b.height || 0) - (a.height || 0));

  return {
    ok: true,
    title,
    poster: parsed.poster,
    video,
    audio: parsed.audio,
    hasBlobOrStream: parsed.hasBlobOrStream,
  };
}

// ---- İndirme takibi ----

function stopPollingIfIdle() {
  const hasActive = jobs.some((j) => j.status === 'downloading' && typeof j.downloadId === 'number');
  if (!hasActive && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function cleanupDownloadRule(downloadId) {
  const ruleId = downloadDnrRules.get(downloadId);
  if (typeof ruleId === 'number') {
    downloadDnrRules.delete(downloadId);
    await removeTempRefererRule(ruleId);
  }
}

async function syncDownloadProgress() {
  const active = jobs.filter((j) => j.status === 'downloading' && typeof j.downloadId === 'number');
  if (active.length === 0) {
    stopPollingIfIdle();
    return;
  }
  let changed = false;
  for (const job of active) {
    try {
      const [item] = await chrome.downloads.search({ id: job.downloadId });
      if (!item) continue;
      if (item.state === 'complete') {
        job.status = 'done';
        job.percent = 100;
        job.bytesReceived = item.totalBytes || item.bytesReceived || job.bytesReceived;
        job.totalBytes = item.totalBytes || job.totalBytes;
        cleanupDownloadRule(job.downloadId);
        changed = true;
      } else if (item.state === 'interrupted') {
        job.status = item.error === 'USER_CANCELED' ? 'cancelled' : 'error';
        job.error = item.error === 'USER_CANCELED' ? '' : (item.error || 'İndirme kesildi.');
        cleanupDownloadRule(job.downloadId);
        changed = true;
      } else {
        const total = item.totalBytes > 0 ? item.totalBytes : job.totalBytes;
        const pct = total > 0 ? Math.min(99, Math.round((item.bytesReceived / total) * 100)) : job.percent;
        if (pct !== job.percent || item.bytesReceived !== job.bytesReceived) {
          job.percent = pct;
          job.bytesReceived = item.bytesReceived || 0;
          job.totalBytes = total || 0;
          changed = true;
        }
      }
    } catch (_e) {}
  }
  if (changed) broadcastState();
  stopPollingIfIdle();
}

function ensurePolling() {
  if (pollTimer) return;
  pollTimer = setInterval(syncDownloadProgress, 500);
}

chrome.downloads.onChanged.addListener((delta) => {
  const job = jobs.find((j) => j.downloadId === delta.id);
  if (!job) return;
  if (delta.state && delta.state.current === 'complete') {
    job.status = 'done';
    job.percent = 100;
    cleanupDownloadRule(delta.id);
    broadcastState();
    stopPollingIfIdle();
  } else if (delta.state && delta.state.current === 'interrupted') {
    const err = delta.error && delta.error.current;
    job.status = err === 'USER_CANCELED' ? 'cancelled' : 'error';
    job.error = err === 'USER_CANCELED' ? '' : (err || 'İndirme kesildi.');
    cleanupDownloadRule(delta.id);
    broadcastState();
    stopPollingIfIdle();
  }
});

async function startDownload(msg) {
  if (!msg || typeof msg.streamUrl !== 'string' || !/^https?:\/\//i.test(msg.streamUrl)) {
    return { ok: false, error: 'Geçersiz akış adresi.' };
  }

  // HLS (.m3u8) akışları için özel tarayıcı içi indirme sekmesi aç
  if (msg.isHls) {
    const hlsJobId = 'hls-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
    const title = typeof msg.title === 'string' && msg.title.trim() ? msg.title.trim() : 'Video';
    hlsJobs.set(hlsJobId, {
      id: hlsJobId,
      url: msg.streamUrl,
      playlistText: typeof msg.playlistText === 'string' ? msg.playlistText : '',
      title,
      ext: msg.ext || 'ts',
      shortTag: msg.shortTag || 'HLS',
      referer: typeof msg.referer === 'string' ? msg.referer : '',
      saveAs: Boolean(msg.saveAs),
    });
    upsertJob({
      id: hlsJobId,
      isHls: true,
      title,
      tag: msg.shortTag || 'HLS',
      status: 'downloading',
      percent: 0,
      bytesReceived: 0,
      totalBytes: 0,
      error: '',
    });
    const runnerUrl = chrome.runtime.getURL('popup/hls-runner.html?jobId=' + encodeURIComponent(hlsJobId));
    await chrome.tabs.create({ url: runnerUrl, active: true });
    return { ok: true, hlsJobId };
  }

  const filename = sanitizeFilename(msg.title, msg.ext);
  const ruleId = msg.referer ? await addTempRefererRule(msg.streamUrl, msg.referer) : null;
  try {
    const downloadId = await chrome.downloads.download({
      url: msg.streamUrl,
      filename,
      saveAs: Boolean(msg.saveAs),
    });
    if (typeof ruleId === 'number') downloadDnrRules.set(downloadId, ruleId);
    const job = {
      id: 'dl-' + downloadId,
      downloadId,
      title: typeof msg.title === 'string' && msg.title.trim() ? msg.title.trim() : filename,
      tag: typeof msg.shortTag === 'string' ? msg.shortTag : String(msg.ext || '').toUpperCase(),
      status: 'downloading',
      percent: 0,
      bytesReceived: 0,
      totalBytes: Number(msg.size) || 0,
      error: '',
    };
    upsertJob(job);
    ensurePolling();
    return { ok: true, downloadId };
  } catch (err) {
    await removeTempRefererRule(ruleId);
    const errMsg = (err && err.message) || 'İndirme başlatılamadı.';
    if (/cancel/i.test(errMsg)) return { ok: false, cancelled: true };
    return { ok: false, error: errMsg };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('oa-dl:')) return false;

  // İçerik betiğinden (hls-bridge.js) gelen gizlenmiş #EXTM3U oynatma listeleri
  if (msg.type === MSG.HLS_SNIFFED) {
    const tabId = sender.tab && sender.tab.id;
    if (typeof tabId === 'number' && typeof msg.playlistText === 'string' && msg.playlistText.startsWith('#EXTM3U')) {
      recordSniffedMedia(tabId, {
        url: typeof msg.url === 'string' ? msg.url : '',
        playlistText: msg.playlistText,
        kind: 'hls',
        referer: typeof msg.referer === 'string' ? msg.referer : '',
      });
    }
    return false;
  }

  if (!fromExtensionPage(sender)) return false;

  if (msg.type === MSG.STATE) {
    sendResponse({ ok: true, jobs });
    return false;
  }

  if (msg.type === MSG.CLEAR_HISTORY) {
    jobs = jobs.filter((j) => j.status === 'downloading');
    broadcastState();
    sendResponse({ ok: true, jobs });
    return false;
  }

  if (msg.type === MSG.FETCH_STREAMS) {
    const videoId = extractYouTubeVideoId(msg.url) || msg.videoId;
    if (!videoId) {
      sendResponse({ ok: false, error: 'Geçersiz YouTube adresi.' });
      return false;
    }
    fetchStreams(videoId, msg.tabId).then(sendResponse);
    return true;
  }

  if (msg.type === MSG.SCAN_PAGE) {
    scanPageMedia(msg.tabId).then(sendResponse);
    return true;
  }

  if (msg.type === MSG.START) {
    startDownload(msg).then(sendResponse);
    return true;
  }

  if (msg.type === MSG.HLS_GET_JOB) {
    const job = hlsJobs.get(msg.jobId) || null;
    sendResponse({ ok: Boolean(job), job });
    return false;
  }

  if (msg.type === MSG.HLS_REPORT) {
    if (msg.jobId) {
      upsertJob({
        id: msg.jobId,
        status: msg.status || 'downloading',
        percent: typeof msg.percent === 'number' ? msg.percent : 0,
        bytesReceived: typeof msg.bytesReceived === 'number' ? msg.bytesReceived : 0,
        downloadId: typeof msg.downloadId === 'number' ? msg.downloadId : undefined,
        error: msg.error || '',
      });
      if (msg.status === 'done' || msg.status === 'error' || msg.status === 'cancelled') {
        hlsJobs.delete(msg.jobId);
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === MSG.HLS_SET_REFERER) {
    addTempRefererRule(msg.url, msg.referer).then((ruleId) => sendResponse({ ok: true, ruleId }));
    return true;
  }

  if (msg.type === MSG.HLS_CLEAR_REFERER) {
    removeTempRefererRule(msg.ruleId).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === MSG.CANCEL) {
    if (typeof msg.downloadId === 'number') {
      chrome.downloads.cancel(msg.downloadId).then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false }),
      );
      return true;
    }
    sendResponse({ ok: false });
    return false;
  }

  if (msg.type === MSG.SHOW) {
    if (typeof msg.downloadId === 'number') {
      try {
        chrome.downloads.show(msg.downloadId);
        sendResponse({ ok: true });
      } catch (_e) {
        sendResponse({ ok: false });
      }
      return false;
    }
    sendResponse({ ok: false });
    return false;
  }

  return false;
});
