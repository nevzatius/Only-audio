// Paylaşılan YouTube tarayıcı içi indirme yardımcıları: service worker, popup ve birim testleri içe aktarır.

export const PREFS_KEY = 'ytDownloadPrefs';

export const MSG = Object.freeze({
  FETCH_STREAMS: 'oa-dl:fetch-streams',
  SCAN_PAGE: 'oa-dl:scan-page',
  STATE: 'oa-dl:state',
  START: 'oa-dl:start',
  CANCEL: 'oa-dl:cancel',
  SHOW: 'oa-dl:show',
  CLEAR_HISTORY: 'oa-dl:clear-history',
  HLS_GET_JOB: 'oa-dl:hls-get-job',
  HLS_REPORT: 'oa-dl:hls-report',
  HLS_SET_REFERER: 'oa-dl:hls-set-referer',
  HLS_CLEAR_REFERER: 'oa-dl:hls-clear-referer',
  HLS_SNIFFED: 'oa-dl:hls-sniffed',
  EVENT: 'oa-dl:event',
});

export const DOWNLOAD_DEFAULTS = Object.freeze({
  mode: 'audio', // 'audio' | 'video'
  saveAs: false, // true = indirirken klasör sor
});

const VALID_MODES = new Set(['audio', 'video']);
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export function normalizeDownloadPrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    mode: VALID_MODES.has(src.mode) ? src.mode : DOWNLOAD_DEFAULTS.mode,
    saveAs: typeof src.saveAs === 'boolean' ? src.saveAs : DOWNLOAD_DEFAULTS.saveAs,
  };
}

// Desteklenen YouTube video adreslerinden 11 karakterlik video kimliğini çıkarır.
export function extractYouTubeVideoId(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch (_e) {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();

  let id = null;
  if (host === 'youtu.be') {
    id = u.pathname.replace(/^\/+/, '').split('/')[0] || null;
  } else if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
    if (u.pathname === '/watch') {
      id = u.searchParams.get('v');
    } else {
      const m = /^\/(?:shorts|live|embed)\/([^/?#]+)/.exec(u.pathname);
      if (m) id = m[1];
    }
  }
  return id && VIDEO_ID_RE.test(id) ? id : null;
}

export function thumbnailUrlFor(videoId) {
  if (!videoId || !VIDEO_ID_RE.test(videoId)) return '';
  return 'https://i.ytimg.com/vi/' + videoId + '/mqdefault.jpg';
}

export function cleanYouTubeTitle(title) {
  const s = String(title || '').trim();
  if (!s) return 'YouTube Videosu';
  return s
    .replace(/^\(\d+\)\s+/, '')
    .replace(/\s*-\s*YouTube(?:\s+Music)?$/i, '')
    .trim() || 'YouTube Videosu';
}

// Windows/macOS/Linux dosya adları için güvenli ad üretir.
export function sanitizeFilename(title, ext) {
  const cleanExt = String(ext || 'mp4')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '') || 'mp4';
  const base = cleanYouTubeTitle(title)
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 120) || 'youtube-video';
  return base + '.' + cleanExt;
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

// Açık YouTube video sekmeleri arasından varsayılanı seçer:
// 1) Aktif sekme YouTube videosuysa o
// 2) Şu an ses çalan (audible) YouTube sekmesi varsa o
// 3) İlk YouTube video sekmesi
export function pickDefaultVideoTab(videoTabs, activeTabId) {
  if (!Array.isArray(videoTabs) || videoTabs.length === 0) return null;
  if (typeof activeTabId === 'number') {
    const active = videoTabs.find((t) => t.id === activeTabId);
    if (active) return active;
  }
  const audible = videoTabs.find((t) => t.audible);
  if (audible) return audible;
  return videoTabs[0];
}

function extFromMime(mimeType, isAudio) {
  const lower = String(mimeType || '').toLowerCase();
  if (isAudio) {
    if (lower.includes('audio/mp4')) return 'm4a';
    if (lower.includes('audio/webm')) return 'webm';
    return 'm4a';
  }
  if (lower.includes('video/mp4')) return 'mp4';
  if (lower.includes('video/webm')) return 'webm';
  return 'mp4';
}

// YouTube player yanıtından doğrudan indirilebilir ses ve birleşik video akışlarını çıkarır.
export function parseStreamsFromPlayerResponse(data) {
  if (!data || typeof data !== 'object') {
    return { isLive: false, title: '', audio: [], video: [] };
  }
  const details = data.videoDetails || {};
  const isLive = Boolean(details.isLiveContent && details.isLive);
  const title = typeof details.title === 'string' ? details.title : '';
  const sd = data.streamingData || {};

  const videoMap = new Map();
  for (const f of Array.isArray(sd.formats) ? sd.formats : []) {
    if (!f || typeof f.url !== 'string' || !f.url) continue;
    const mime = String(f.mimeType || '');
    if (!mime.startsWith('video/')) continue;
    const ext = extFromMime(mime, false);
    const height = Number(f.height) || 0;
    const qualityLabel = f.qualityLabel || (height ? height + 'p' : 'Video');
    const size = Number(f.contentLength) || 0;
    const key = `${qualityLabel}-${ext}`;
    const prev = videoMap.get(key);
    const bitrate = Number(f.bitrate) || 0;
    if (!prev || bitrate > prev.bitrate) {
      const sizeStr = formatBytes(size);
      videoMap.set(key, {
        id: 'v-' + (f.itag || key),
        itag: f.itag || 0,
        url: f.url,
        ext,
        height,
        bitrate,
        size,
        label: `${qualityLabel} ${ext.toUpperCase()}${sizeStr ? ' • ' + sizeStr : ''}`,
        shortTag: qualityLabel,
      });
    }
  }

  const audioMap = new Map();
  for (const f of Array.isArray(sd.adaptiveFormats) ? sd.adaptiveFormats : []) {
    if (!f || typeof f.url !== 'string' || !f.url) continue;
    const mime = String(f.mimeType || '');
    if (!mime.startsWith('audio/')) continue;
    const ext = extFromMime(mime, true);
    const bitrate = Number(f.bitrate) || Number(f.averageBitrate) || 0;
    const kbps = Math.round(bitrate / 1000);
    const size = Number(f.contentLength) || 0;
    // Aynı itag/dil varyantlarından orijinal veya en yüksek bit hızlı olanı tut
    const trackKey = `${f.itag || 0}-${ext}`;
    const prev = audioMap.get(trackKey);
    const isDefaultTrack = Boolean(f.audioTrack && f.audioTrack.audioIsDefault);
    if (!prev || (isDefaultTrack && !prev.isDefaultTrack) || bitrate > prev.bitrate) {
      const codecName = ext === 'm4a' ? 'M4A' : 'WebM/Opus';
      const sizeStr = formatBytes(size);
      audioMap.set(trackKey, {
        id: 'a-' + (f.itag || trackKey),
        itag: f.itag || 0,
        url: f.url,
        ext,
        bitrate,
        size,
        isDefaultTrack,
        label: `${codecName}${kbps ? ' • ' + kbps + ' kbps' : ''}${sizeStr ? ' • ' + sizeStr : ''}`,
        shortTag: ext.toUpperCase(),
      });
    }
  }

  const video = [...videoMap.values()].sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));
  // M4A ve yüksek bit hızını öne al
  const audio = [...audioMap.values()].sort((a, b) => {
    if (a.ext !== b.ext) return a.ext === 'm4a' ? -1 : 1;
    return b.bitrate - a.bitrate;
  });

  return { isLive, title, audio, video };
}

const VIDEO_EXT_RE = /\.(mp4|webm|m4v|mov|ogv|mkv)(?:$|[?#])/i;
const AUDIO_EXT_RE = /\.(mp3|m4a|ogg|oga|wav|aac|flac|opus)(?:$|[?#])/i;
const HLS_EXT_RE = /\.m3u8(?:$|[?#])/i;
const DASH_EXT_RE = /\.mpd(?:$|[?#])/i;
const PAGE_EXT_RE = /\.(html?|php|aspx?|jsp)(?:$|[?#])/i;

function isHttpUrl(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (_e) {
    return false;
  }
}

function inferExtFromUrl(url, kind) {
  const vm = VIDEO_EXT_RE.exec(url);
  if (vm) return { ext: vm[1].toLowerCase(), kind: 'video' };
  const am = AUDIO_EXT_RE.exec(url);
  if (am) return { ext: am[1].toLowerCase(), kind: 'audio' };
  return { ext: kind === 'audio' ? 'mp3' : 'mp4', kind: kind === 'audio' ? 'audio' : 'video' };
}

export function formatDuration(seconds) {
  const s = Math.floor(Number(seconds));
  if (!Number.isFinite(s) || s <= 0) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

// Herhangi bir web sayfasından toplanan ham medya adaylarını ayıklar ve tekilleştirir.
export function parseGenericMediaCandidates(rawItems) {
  const items = Array.isArray(rawItems) ? rawItems : [];
  const videoMap = new Map();
  const audioMap = new Map();
  const hlsMap = new Map();
  let hasBlobOrStream = false;
  let poster = '';

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (!poster && typeof item.poster === 'string' && isHttpUrl(item.poster)) {
      poster = item.poster;
    }
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    const playlistText = typeof item.playlistText === 'string' ? item.playlistText : '';
    if (!url && !playlistText) continue;

    const mime = String(item.mimeType || '').toLowerCase();
    const isHls = Boolean(playlistText) || item.kind === 'hls' || HLS_EXT_RE.test(url) || mime.includes('mpegurl');
    if (isHls) {
      const hlsKey = url || ('inline-' + playlistText.length);
      const prev = hlsMap.get(hlsKey);
      if (!prev || (playlistText && !prev.playlistText)) {
        hlsMap.set(hlsKey, {
          url,
          playlistText: playlistText || (prev && prev.playlistText) || '',
          referer: typeof item.referer === 'string' ? item.referer : ((prev && prev.referer) || ''),
        });
      }
      continue;
    }

    if (url.startsWith('blob:') || url.startsWith('data:') || DASH_EXT_RE.test(url)) {
      hasBlobOrStream = true;
      continue;
    }
    if (!isHttpUrl(url)) continue;

    // HTML/PHP sayfa adreslerini gerçek video/ses MIME tipi yoksa ele (sahte .htm indirmesini önler)
    if (mime.startsWith('text/html')) continue;
    if (PAGE_EXT_RE.test(url) && !mime.startsWith('video/') && !mime.startsWith('audio/')) continue;

    // MIME tipi varsa ondan, yoksa uzantıdan tür çıkar
    let kind = item.kind === 'audio' ? 'audio' : 'video';
    let ext = '';
    if (mime.startsWith('audio/')) {
      kind = 'audio';
      ext = extFromMime(mime, true);
    } else if (mime.startsWith('video/')) {
      kind = 'video';
      ext = extFromMime(mime, false);
    } else {
      const inferred = inferExtFromUrl(url, kind);
      kind = inferred.kind;
      ext = inferred.ext;
    }

    const width = Number(item.width) || 0;
    const height = Number(item.height) || 0;
    const duration = Number(item.duration) || 0;
    const size = Number(item.size) || 0;
    const referer = typeof item.referer === 'string' ? item.referer : '';
    const targetMap = kind === 'audio' ? audioMap : videoMap;
    const prev = targetMap.get(url);

    // Aynı URL için daha zengin meta veri (çözünürlük/süre) varsa güncelle
    if (!prev || height > prev.height || duration > prev.duration || (referer && !prev.referer)) {
      const parts = [];
      if (kind === 'video' && height > 0) parts.push(height + 'p');
      parts.push(ext.toUpperCase());
      const durStr = formatDuration(duration);
      if (durStr) parts.push(durStr);
      const sizeStr = formatBytes(size);
      if (sizeStr) parts.push(sizeStr);

      targetMap.set(url, {
        id: (kind === 'audio' ? 'ga-' : 'gv-') + targetMap.size,
        url,
        ext,
        width,
        height,
        duration,
        size,
        referer: referer || (prev && prev.referer) || '',
        label: parts.join(' • '),
        shortTag: kind === 'video' && height > 0 ? height + 'p' : ext.toUpperCase(),
      });
    }
  }

  const video = [...videoMap.values()].sort((a, b) => (b.height - a.height) || (b.duration - a.duration));
  const audio = [...audioMap.values()].sort((a, b) => (b.duration - a.duration) || (b.size - a.size));
  const hls = [...hlsMap.values()];
  return { video, audio, hls, poster, hasBlobOrStream };
}
