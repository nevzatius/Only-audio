// Tarayıcı içi HLS (.m3u8) parça indirici ve birleştirici.
import { MSG, formatBytes, sanitizeFilename } from '../shared/download.js';
import { buildAesIv, parseM3u8, stripLeadingTsGarbage } from '../shared/hls.js';

const CONCURRENCY = 6;
const MAX_RETRIES = 3;

const titleEl = document.getElementById('title');
const statusEl = document.getElementById('status');
const fillEl = document.getElementById('fill');
const segInfoEl = document.getElementById('seg-info');
const sizeInfoEl = document.getElementById('size-info');
const errEl = document.getElementById('error');
const cancelBtn = document.getElementById('cancel-btn');
const showBtn = document.getElementById('show-btn');

const controller = new AbortController();
let cancelled = false;
let jobId = '';
let savedDownloadId = null;
const dnrRules = [];

function report(patch) {
  if (!jobId) return;
  chrome.runtime.sendMessage({ type: MSG.HLS_REPORT, jobId, ...patch }).catch(() => {});
}

async function addRefererFor(url, referer) {
  if (!referer || !url) return;
  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.HLS_SET_REFERER, url, referer });
    if (res && typeof res.ruleId === 'number') dnrRules.push(res.ruleId);
  } catch (_e) {}
}

async function clearAllRefererRules() {
  while (dnrRules.length > 0) {
    const ruleId = dnrRules.pop();
    try {
      await chrome.runtime.sendMessage({ type: MSG.HLS_CLEAR_REFERER, ruleId });
    } catch (_e) {}
  }
}

async function fetchBufferWithRetry(url) {
  let lastErr;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    if (cancelled) throw new Error('İptal edildi.');
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      lastErr = err;
      if (cancelled) throw err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr || new Error('Parça indirilemedi.');
}

async function run() {
  const params = new URLSearchParams(location.search);
  jobId = params.get('jobId') || '';
  if (!jobId) {
    statusEl.textContent = 'Geçersiz indirme görevi.';
    cancelBtn.hidden = true;
    return;
  }

  const info = await chrome.runtime.sendMessage({ type: MSG.HLS_GET_JOB, jobId });
  if (!info || !info.ok || !info.job) {
    statusEl.textContent = 'İndirme bilgisi bulunamadı (sekme yenilenmiş olabilir).';
    cancelBtn.hidden = true;
    return;
  }

  const job = info.job;
  titleEl.textContent = `${job.title} (${job.shortTag || 'HLS'})`;

  try {
    const refHosts = new Set();
    const ensureRef = async (url) => {
      if (!job.referer || !url) return;
      try {
        const h = new URL(url).hostname;
        if (refHosts.has(h)) return;
        refHosts.add(h);
        await addRefererFor(url, job.referer);
      } catch (_e) {}
    };

    let playlistUrl = job.url;
    let parsed;
    if (job.playlistText) {
      parsed = parseM3u8(job.playlistText, /^https?:\/\//i.test(playlistUrl) ? playlistUrl : job.referer);
    } else {
      await ensureRef(playlistUrl);
      const res = await fetch(playlistUrl, { signal: controller.signal });
      if (!res.ok) throw new Error('Oynatma listesi alınamadı (HTTP ' + res.status + ').');
      parsed = parseM3u8(await res.text(), playlistUrl);
    }

    if (parsed.isMaster) {
      if (parsed.variants.length === 0) throw new Error('Oynatma listesinde akış bulunamadı.');
      playlistUrl = parsed.variants[0].url;
      await ensureRef(playlistUrl);
      const res = await fetch(playlistUrl, { signal: controller.signal });
      if (!res.ok) throw new Error('Kalite akışı alınamadı (HTTP ' + res.status + ').');
      parsed = parseM3u8(await res.text(), playlistUrl);
    }

    if (parsed.unsupportedEncryption) {
      throw new Error('Bu video DRM / desteklenmeyen şifreleme kullanıyor.');
    }
    if (!parsed.segments.length) {
      throw new Error('İndirilecek video parçası bulunamadı.');
    }

    const total = parsed.segments.length;
    const chunks = new Array(total);
    const keyCache = new Map();
    let initChunk = null;
    let doneCount = 0;
    let totalBytes = 0;

    if (parsed.initSegmentUrl) {
      await ensureRef(parsed.initSegmentUrl);
      initChunk = await fetchBufferWithRetry(parsed.initSegmentUrl);
      totalBytes += initChunk.byteLength;
    }

    async function getCryptoKey(uri) {
      if (keyCache.has(uri)) return keyCache.get(uri);
      await ensureRef(uri);
      const raw = await fetchBufferWithRetry(uri);
      const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-CBC' }, false, ['decrypt']);
      keyCache.set(uri, key);
      return key;
    }

    statusEl.textContent = 'Video parçaları indiriliyor… (bu sekmeyi açık tutun)';
    segInfoEl.textContent = `0 / ${total} parça`;

    let cursor = 0;
    async function worker() {
      while (!cancelled) {
        const idx = cursor++;
        if (idx >= total) return;
        const seg = parsed.segments[idx];
        await ensureRef(seg.url);
        let data = await fetchBufferWithRetry(seg.url);
        if (seg.key && seg.key.method === 'AES-128') {
          const key = await getCryptoKey(seg.key.uri);
          const iv = buildAesIv(seg.key.iv, seg.seq);
          const decrypted = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, data);
          data = new Uint8Array(decrypted);
        }
        data = stripLeadingTsGarbage(data);
        chunks[idx] = data;
        doneCount++;
        totalBytes += data.byteLength;
        const pct = Math.min(99, Math.round((doneCount / total) * 100));
        fillEl.style.width = pct + '%';
        segInfoEl.textContent = `${doneCount} / ${total} parça (${pct}%)`;
        sizeInfoEl.textContent = formatBytes(totalBytes) || '0 MB';
        if (doneCount % 3 === 0 || doneCount === total) {
          report({ status: 'downloading', percent: pct, bytesReceived: totalBytes });
        }
      }
    }

    const workers = Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker());
    await Promise.all(workers);

    if (cancelled) {
      statusEl.textContent = 'İndirme iptal edildi.';
      report({ status: 'cancelled' });
      return;
    }

    statusEl.textContent = 'Video birleştiriliyor ve kaydediliyor…';
    const parts = initChunk ? [initChunk, ...chunks] : chunks;
    const ext = parsed.ext || 'ts';
    const mime = ext === 'mp4' ? 'video/mp4' : 'video/mp2t';
    const blob = new Blob(parts, { type: mime });
    const blobUrl = URL.createObjectURL(blob);
    const filename = sanitizeFilename(job.title, ext);

    savedDownloadId = await chrome.downloads.download({
      url: blobUrl,
      filename,
      saveAs: Boolean(job.saveAs),
    });

    fillEl.style.width = '100%';
    statusEl.textContent = 'Tamamlandı! Dosya indirildi: ' + filename;
    cancelBtn.hidden = true;
    showBtn.hidden = false;
    report({ status: 'done', percent: 100, bytesReceived: totalBytes, downloadId: savedDownloadId });

    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  } catch (err) {
    if (cancelled) {
      statusEl.textContent = 'İndirme iptal edildi.';
      report({ status: 'cancelled' });
    } else {
      const message = (err && err.message) || 'İndirme başarısız oldu.';
      statusEl.textContent = 'Hata oluştu';
      errEl.textContent = message;
      errEl.hidden = false;
      cancelBtn.hidden = true;
      report({ status: 'error', error: message });
    }
  } finally {
    await clearAllRefererRules();
  }
}

cancelBtn.addEventListener('click', () => {
  cancelled = true;
  controller.abort();
  cancelBtn.disabled = true;
  statusEl.textContent = 'İptal ediliyor…';
});

showBtn.addEventListener('click', () => {
  if (typeof savedDownloadId === 'number') {
    chrome.downloads.show(savedDownloadId);
  }
});

run();
