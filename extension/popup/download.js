// Popup "İndir" sekmesi: YouTube ve diğer sitelerdeki videoları/sesleri algılar, doğrudan tarayıcıdan indirir.
import {
  MSG,
  PREFS_KEY,
  cleanYouTubeTitle,
  extractYouTubeVideoId,
  formatBytes,
  normalizeDownloadPrefs,
  pickDefaultVideoTab,
  thumbnailUrlFor,
} from '../shared/download.js';

const tabBtnMain = document.getElementById('tab-btn-main');
const tabBtnDownload = document.getElementById('tab-btn-download');
const panelMain = document.getElementById('tab-panel-main');
const panelDownload = document.getElementById('tab-panel-download');

const statusEl = document.getElementById('dl-status');
const refreshBtn = document.getElementById('dl-refresh-btn');
const permBoxEl = document.getElementById('dl-perm-box');
const grantPermBtn = document.getElementById('dl-grant-perm');

const emptyEl = document.getElementById('dl-empty');
const emptyTextEl = document.getElementById('dl-empty-text');
const videoWrapEl = document.getElementById('dl-video-wrap');
const tabPickerWrapEl = document.getElementById('dl-tab-picker-wrap');
const tabSelectEl = document.getElementById('dl-tab-select');
const thumbEl = document.getElementById('dl-thumb');
const titleEl = document.getElementById('dl-title');
const badgeEl = document.getElementById('dl-badge');

const modeAudioBtn = document.getElementById('dl-mode-audio');
const modeVideoBtn = document.getElementById('dl-mode-video');
const streamLabelEl = document.getElementById('dl-stream-label');
const streamSelectEl = document.getElementById('dl-stream-select');
const saveAsEl = document.getElementById('dl-saveas');

const startBtn = document.getElementById('dl-start-btn');
const msgEl = document.getElementById('dl-msg');

const jobsWrapEl = document.getElementById('dl-jobs-wrap');
const jobsListEl = document.getElementById('dl-jobs-list');
const clearBtn = document.getElementById('dl-clear-btn');

let prefs = normalizeDownloadPrefs({});
let videoTabs = []; // { id, source: 'youtube'|'generic', videoId?, url, host, cleanTitle, audible, active, prefetched? }
let selectedTabId = null;
let currentStreams = null; // { isLive, title, poster?, audio: [], video: [] }
let activeMode = 'audio'; // mevcut sekme için etkin mod
let loadingStreams = false;
let fetchSeq = 0;
let loadedOnce = false;

function showMsg(text) {
  msgEl.textContent = text;
  msgEl.hidden = !text;
}

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.className = 'dl-status' + (kind ? ' ' + kind : '');
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch (_e) {
    return '';
  }
}

function isHttpTab(tab) {
  return Boolean(tab && typeof tab.url === 'string' && /^https?:\/\//i.test(tab.url));
}

function setActiveTab(which) {
  const isDl = which === 'download';
  tabBtnMain.classList.toggle('active', !isDl);
  tabBtnMain.setAttribute('aria-selected', String(!isDl));
  panelMain.hidden = isDl;

  tabBtnDownload.classList.toggle('active', isDl);
  tabBtnDownload.setAttribute('aria-selected', String(isDl));
  panelDownload.hidden = !isDl;

  if (isDl) {
    if (!loadedOnce) {
      loadedOnce = true;
      loadDownloadTab();
    } else {
      refreshVideos();
      refreshJobs();
    }
  }
}

async function readPrefs() {
  try {
    const raw = await chrome.storage.local.get([PREFS_KEY]);
    prefs = normalizeDownloadPrefs(raw[PREFS_KEY]);
    activeMode = prefs.mode;
  } catch (_e) {
    prefs = normalizeDownloadPrefs({});
    activeMode = prefs.mode;
  }
}

async function savePrefs() {
  try {
    await chrome.storage.local.set({ [PREFS_KEY]: prefs });
  } catch (_e) {}
}

function activeList() {
  if (!currentStreams) return [];
  return activeMode === 'audio' ? currentStreams.audio : currentStreams.video;
}

function chooseEffectiveMode(streams) {
  if (!streams) return prefs.mode;
  const hasAudio = streams.audio.length > 0;
  const hasVideo = streams.video.length > 0;
  if (prefs.mode === 'audio' && !hasAudio && hasVideo) return 'video';
  if (prefs.mode === 'video' && !hasVideo && hasAudio) return 'audio';
  return prefs.mode;
}

function renderStreams() {
  const isAudio = activeMode === 'audio';
  modeAudioBtn.classList.toggle('active', isAudio);
  modeAudioBtn.setAttribute('aria-pressed', String(isAudio));
  modeVideoBtn.classList.toggle('active', !isAudio);
  modeVideoBtn.setAttribute('aria-pressed', String(!isAudio));
  streamLabelEl.textContent = isAudio ? 'Ses akışı' : 'Video akışı';
  saveAsEl.checked = prefs.saveAs;

  streamSelectEl.replaceChildren();
  if (loadingStreams) {
    const opt = document.createElement('option');
    opt.textContent = 'Akışlar yükleniyor…';
    streamSelectEl.append(opt);
    streamSelectEl.disabled = true;
    startBtn.disabled = true;
    startBtn.textContent = 'İndir';
    return;
  }

  const list = activeList();
  if (!currentStreams || list.length === 0) {
    const opt = document.createElement('option');
    opt.textContent = currentStreams && currentStreams.isLive
      ? 'Canlı yayınlar indirilemez'
      : (isAudio ? 'Uygun ses akışı bulunamadı' : 'Uygun video akışı bulunamadı');
    streamSelectEl.append(opt);
    streamSelectEl.disabled = true;
    startBtn.disabled = true;
    startBtn.textContent = isAudio ? 'Ses indir' : 'Video indir';
    return;
  }

  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = s.label;
    streamSelectEl.append(opt);
  }
  streamSelectEl.disabled = false;
  startBtn.disabled = false;
  startBtn.textContent = isAudio ? 'Ses indir' : 'Video indir';
}

function updateThumb(item, poster) {
  const src = item.source === 'youtube' ? thumbnailUrlFor(item.videoId) : (poster || '');
  if (src) {
    thumbEl.src = src;
    thumbEl.hidden = false;
  } else {
    thumbEl.removeAttribute('src');
    thumbEl.hidden = true;
  }
}

async function loadStreamsForSelected() {
  const item = videoTabs.find((t) => t.id === selectedTabId);
  const seq = ++fetchSeq;
  currentStreams = null;
  showMsg('');

  if (!item) {
    loadingStreams = false;
    setStatus('İndirilebilir video yok');
    renderStreams();
    return;
  }

  if (item.source === 'generic' && item.prefetched) {
    loadingStreams = false;
    currentStreams = item.prefetched;
    activeMode = chooseEffectiveMode(currentStreams);
    updateThumb(item, currentStreams.poster);
    if (currentStreams.title) titleEl.textContent = currentStreams.title;
    setStatus('● Sayfada medya bulundu', 'ok');
    renderStreams();
    return;
  }

  loadingStreams = true;
  setStatus('Video akışları alınıyor…');
  renderStreams();

  try {
    const res = item.source === 'youtube'
      ? await chrome.runtime.sendMessage({
        type: MSG.FETCH_STREAMS,
        videoId: item.videoId,
        url: item.url,
        tabId: item.id,
      })
      : await chrome.runtime.sendMessage({
        type: MSG.SCAN_PAGE,
        tabId: item.id,
      });

    if (seq !== fetchSeq) return;
    loadingStreams = false;

    if (!res || !res.ok) {
      setStatus('Akış alınamadı', 'err');
      showMsg((res && res.error) || 'Video akışı alınamadı.');
      renderStreams();
      return;
    }

    currentStreams = res;
    activeMode = chooseEffectiveMode(res);
    updateThumb(item, res.poster);
    if (res.title) {
      titleEl.textContent = item.source === 'youtube' ? cleanYouTubeTitle(res.title) : res.title;
    }
    if (res.isLive) {
      setStatus('Canlı yayın desteklenmiyor', 'err');
    } else if (res.audio.length === 0 && res.video.length === 0) {
      setStatus('Doğrudan akış bulunamadı', 'err');
      if (res.hasBlobOrStream) {
        showMsg('Bu sitedeki video parçalı akış (blob/HLS/DRM) kullanıyor; doğrudan indirilebilir dosya bulunamadı.');
      }
    } else {
      setStatus('● Tarayıcı içi indirme hazır', 'ok');
    }
    renderStreams();
  } catch (_e) {
    if (seq !== fetchSeq) return;
    loadingStreams = false;
    setStatus('Bağlantı hatası', 'err');
    showMsg('Akış bilgileri alınırken hata oluştu.');
    renderStreams();
  }
}

function renderSelectedVideo(emptyReason = '') {
  const item = videoTabs.find((t) => t.id === selectedTabId) || null;
  if (!item) {
    emptyEl.hidden = false;
    emptyTextEl.textContent = emptyReason || 'Bu sayfada veya açık YouTube sekmelerinde indirilebilir video bulunamadı.';
    videoWrapEl.hidden = true;
    setStatus('İndirilebilir video yok');
    return;
  }
  emptyEl.hidden = true;
  videoWrapEl.hidden = false;

  updateThumb(item, item.prefetched && item.prefetched.poster);
  titleEl.textContent = item.cleanTitle;

  const badges = [];
  if (item.source === 'generic' && item.host) badges.push(item.host);
  else if (item.source === 'youtube') badges.push('YouTube');
  if (item.active) badges.push('Aktif sekme');
  if (item.audible) badges.push('Oynatılıyor');
  badgeEl.textContent = badges.join(' • ');
}

function renderTabPicker() {
  tabSelectEl.replaceChildren();
  for (const item of videoTabs) {
    const opt = document.createElement('option');
    opt.value = String(item.id);
    const prefix = item.audible ? '▶ ' : '';
    const siteTag = item.source === 'youtube' ? '[YouTube] ' : (item.host ? `[${item.host}] ` : '');
    opt.textContent = prefix + siteTag + item.cleanTitle;
    if (item.id === selectedTabId) opt.selected = true;
    tabSelectEl.append(opt);
  }
  tabPickerWrapEl.hidden = videoTabs.length <= 1;
}

async function checkSiteWidePermission(isYouTubeActive) {
  let hasAll = false;
  try {
    hasAll = await chrome.permissions.contains({ origins: ['*://*/*'] });
  } catch (_e) {}
  permBoxEl.hidden = hasAll || isYouTubeActive;
  return hasAll;
}

async function refreshVideos() {
  let activeTab = null;
  let activeTabId = null;
  let activeHasBlobOnly = false;
  const found = [];
  const seen = new Set();

  setStatus('Videolar taranıyor…');

  try {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (active) {
      activeTab = active;
      activeTabId = active.id;
    }

    const isYtActive = Boolean(activeTab && extractYouTubeVideoId(activeTab.url));
    await checkSiteWidePermission(isYtActive);

    // 1) Aktif sekme YouTube değilse, doğrudan sayfadaki ve webRequest ile yakalanan medya kaynaklarını tara
    if (activeTab && isHttpTab(activeTab) && !isYtActive) {
      try {
        const scan = await chrome.runtime.sendMessage({ type: MSG.SCAN_PAGE, tabId: activeTab.id });
        if (scan && scan.ok) {
          if (scan.video.length > 0 || scan.audio.length > 0) {
            seen.add(activeTab.id);
            found.push({
              id: activeTab.id,
              source: 'generic',
              url: activeTab.url,
              host: hostOf(activeTab.url),
              cleanTitle: (scan.title || activeTab.title || hostOf(activeTab.url) || 'Sayfa Videosu').trim(),
              audible: Boolean(activeTab.audible),
              active: true,
              prefetched: scan,
            });
          } else if (scan.hasBlobOrStream) {
            activeHasBlobOnly = true;
          }
        }
      } catch (_e) {}
    }

    // 2) Tüm açık YouTube video sekmelerini ekle
    const ytTabs = await chrome.tabs.query({ url: ['*://*.youtube.com/*', '*://youtu.be/*'] });
    const ytCandidates = activeTab ? [activeTab, ...ytTabs] : ytTabs;
    for (const tab of ytCandidates) {
      if (!tab || typeof tab.id !== 'number' || seen.has(tab.id)) continue;
      const videoId = extractYouTubeVideoId(tab.url);
      if (!videoId) continue;
      seen.add(tab.id);
      found.push({
        id: tab.id,
        source: 'youtube',
        videoId,
        url: tab.url,
        host: hostOf(tab.url),
        cleanTitle: cleanYouTubeTitle(tab.title),
        audible: Boolean(tab.audible),
        active: tab.id === activeTabId,
      });
    }
  } catch (_e) {}

  videoTabs = found;
  if (!videoTabs.some((t) => t.id === selectedTabId)) {
    const def = pickDefaultVideoTab(videoTabs, activeTabId);
    selectedTabId = def ? def.id : null;
  }
  const emptyReason = activeHasBlobOnly
    ? 'Bu sayfada gömülü/parçalı akış algılandı. Yukarıdan "Tüm sitelerde video yakalamayı aç" iznini verip videoyu birkaç saniye oynattıktan sonra Yenile\'ye tıklayın.'
    : '';
  renderTabPicker();
  renderSelectedVideo(emptyReason);
  if (videoTabs.length > 0) {
    await loadStreamsForSelected();
  }
}

function formatStatusText(job) {
  if (job.status === 'downloading') {
    const parts = [];
    if (job.percent > 0) parts.push(Math.round(job.percent) + '%');
    else parts.push('İndiriliyor…');
    if (job.bytesReceived > 0 && job.totalBytes > 0) {
      parts.push(`${formatBytes(job.bytesReceived)} / ${formatBytes(job.totalBytes)}`);
    } else if (job.bytesReceived > 0) {
      parts.push(formatBytes(job.bytesReceived));
    }
    return parts.join(' • ');
  }
  if (job.status === 'done') return 'Tamamlandı';
  if (job.status === 'cancelled') return 'İptal edildi';
  return 'Hata';
}

function renderJobs(jobs) {
  const list = Array.isArray(jobs) ? jobs : [];
  jobsWrapEl.hidden = list.length === 0;
  jobsListEl.replaceChildren();

  for (const job of list) {
    const li = document.createElement('li');
    li.className = 'dl-job';

    const top = document.createElement('div');
    top.className = 'dl-job-top';
    const name = document.createElement('span');
    name.className = 'dl-job-title';
    name.textContent = job.title;
    name.title = job.title;
    const tag = document.createElement('span');
    tag.className = 'dl-job-tag';
    tag.textContent = job.tag || '';
    top.append(name, tag);
    li.append(top);

    const track = document.createElement('div');
    track.className = 'dl-progress-track';
    const fill = document.createElement('div');
    fill.className = 'dl-progress-fill';
    const pct = job.status === 'done' ? 100 : Math.max(0, Math.min(100, Number(job.percent) || 0));
    fill.style.width = pct + '%';
    track.append(fill);
    li.append(track);

    const foot = document.createElement('div');
    foot.className = 'dl-job-foot';
    const st = document.createElement('span');
    st.textContent = formatStatusText(job);
    foot.append(st);

    if (job.status === 'downloading') {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.textContent = 'İptal';
      cancelBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: MSG.CANCEL, downloadId: job.downloadId }).catch(() => {});
      });
      foot.append(cancelBtn);
    } else if (job.status === 'done' && typeof job.downloadId === 'number') {
      const showBtn = document.createElement('button');
      showBtn.type = 'button';
      showBtn.textContent = 'Klasörde göster';
      showBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: MSG.SHOW, downloadId: job.downloadId }).catch(() => {});
      });
      foot.append(showBtn);
    }
    li.append(foot);

    if (job.status === 'error' && job.error) {
      const err = document.createElement('div');
      err.className = 'dl-job-err';
      err.textContent = job.error;
      li.append(err);
    }
    jobsListEl.append(li);
  }
}

async function refreshJobs() {
  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.STATE });
    if (res && res.ok) renderJobs(res.jobs);
  } catch (_e) {}
}

async function loadDownloadTab() {
  await readPrefs();
  renderStreams();
  await Promise.all([refreshVideos(), refreshJobs()]);
}

export function initDownload() {
  tabBtnMain.addEventListener('click', () => setActiveTab('main'));
  tabBtnDownload.addEventListener('click', () => setActiveTab('download'));

  refreshBtn.addEventListener('click', () => {
    refreshVideos();
  });

  grantPermBtn.addEventListener('click', () => {
    // permissions.request kullanıcı jestinden çağrılmalı
    chrome.permissions.request({ origins: ['*://*/*'] }).then(
      (granted) => {
        if (granted) {
          permBoxEl.hidden = true;
          refreshVideos();
        }
      },
      () => {},
    );
  });

  tabSelectEl.addEventListener('change', () => {
    selectedTabId = Number(tabSelectEl.value);
    renderSelectedVideo();
    loadStreamsForSelected();
  });

  modeAudioBtn.addEventListener('click', () => {
    prefs.mode = 'audio';
    activeMode = 'audio';
    savePrefs();
    renderStreams();
  });

  modeVideoBtn.addEventListener('click', () => {
    prefs.mode = 'video';
    activeMode = 'video';
    savePrefs();
    renderStreams();
  });

  saveAsEl.addEventListener('change', () => {
    prefs.saveAs = saveAsEl.checked;
    savePrefs();
  });

  startBtn.addEventListener('click', async () => {
    const list = activeList();
    const idx = Number(streamSelectEl.value);
    const stream = list[idx];
    const item = videoTabs.find((t) => t.id === selectedTabId);
    if (!stream || !item) return;

    showMsg('');
    startBtn.disabled = true;
    try {
      const title = (currentStreams && currentStreams.title) || item.cleanTitle;
      const res = await chrome.runtime.sendMessage({
        type: MSG.START,
        streamUrl: stream.url,
        playlistText: stream.playlistText || '',
        isHls: Boolean(stream.isHls),
        referer: stream.referer || '',
        title,
        ext: stream.ext,
        shortTag: stream.shortTag,
        size: stream.size,
        saveAs: prefs.saveAs,
      });
      if (!res || (!res.ok && !res.cancelled)) {
        showMsg((res && res.error) || 'İndirme başlatılamadı.');
      }
    } catch (_e) {
      showMsg('İndirme başlatılamadı.');
    } finally {
      startBtn.disabled = activeList().length === 0;
    }
  });

  clearBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: MSG.CLEAR_HISTORY }).catch(() => {});
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === MSG.EVENT) renderJobs(msg.jobs);
  });
}
