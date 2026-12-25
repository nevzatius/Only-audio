// Sayfa teması (aydınlık / karanlık) içerik betiği.
// YouTube'da yerel <html dark> özniteliğini kullanır; diğer sitelerde akıllı filtre uygular.
(() => {
  if (window.__oaThemeLoaded) return;
  window.__oaThemeLoaded = true;

  const STYLE_ID = 'oa-page-theme-style';
  const STORE_KEY = 'siteThemes';
  const MSG_APPLY = 'oa-theme:apply';
  const host = location.hostname.toLowerCase();
  const isYT = host === 'youtube.com' || host.endsWith('.youtube.com');

  let currentMode = 'auto'; // 'auto' | 'light' | 'dark'
  let ytOriginalDark = null;
  let ytObserver = null;
  let applyingYt = false;

  function parseDarkColor(rgbStr) {
    const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(String(rgbStr || '').trim());
    if (!m) return null;
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
    const lum = (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255;
    return lum < 0.45;
  }

  function detectPageDark() {
    try {
      const root = document.documentElement;
      const body = document.body;
      if (body) {
        const bodyDark = parseDarkColor(window.getComputedStyle(body).backgroundColor);
        if (bodyDark !== null) return bodyDark;
      }
      if (root) {
        const rootDark = parseDarkColor(window.getComputedStyle(root).backgroundColor);
        if (rootDark !== null) return rootDark;
      }
    } catch (_e) {}
    return false;
  }

  function removeStyle() {
    const el = document.getElementById(STYLE_ID);
    if (el) el.remove();
  }

  function ensureStyle(cssText) {
    let el = document.getElementById(STYLE_ID);
    if (!el) {
      el = document.createElement('style');
      el.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(el);
    }
    if (el.textContent !== cssText) el.textContent = cssText;
  }

  function stopYtObserver() {
    if (ytObserver) {
      ytObserver.disconnect();
      ytObserver = null;
    }
  }

  function applyYouTube(mode) {
    const html = document.documentElement;
    if (!html) return;

    if (ytOriginalDark === null) {
      ytOriginalDark = html.hasAttribute('dark');
    }

    stopYtObserver();
    applyingYt = true;
    try {
      if (mode === 'auto') {
        removeStyle();
        if (ytOriginalDark) html.setAttribute('dark', '');
        else html.removeAttribute('dark');
        return;
      }

      const wantDark = mode === 'dark';
      if (wantDark) html.setAttribute('dark', '');
      else html.removeAttribute('dark');
      ensureStyle(`:root { color-scheme: ${wantDark ? 'dark' : 'light'} !important; }`);
    } finally {
      applyingYt = false;
    }

    // YouTube SPA gezinmesinde dark özniteliğini geri çevirirse koru
    ytObserver = new MutationObserver(() => {
      if (applyingYt || currentMode === 'auto') return;
      const wantDark = currentMode === 'dark';
      const hasDark = html.hasAttribute('dark');
      if (wantDark !== hasDark) {
        applyingYt = true;
        try {
          if (wantDark) html.setAttribute('dark', '');
          else html.removeAttribute('dark');
        } finally {
          applyingYt = false;
        }
      }
    });
    ytObserver.observe(html, { attributes: true, attributeFilter: ['dark'] });
  }

  function buildInvertCss(targetMode) {
    const bg = targetMode === 'dark' ? '#111111' : '#ffffff';
    return [
      `html { filter: invert(0.92) hue-rotate(180deg) !important; background-color: ${bg} !important; color-scheme: ${targetMode} !important; }`,
      'img, video, canvas, iframe, svg image, #only-audio-cover { filter: invert(1) hue-rotate(180deg) !important; }',
      'iframe img, iframe video, #only-audio-cover * { filter: none !important; }',
    ].join('\n');
  }

  function applyGeneric(mode) {
    if (mode === 'auto') {
      removeStyle();
      return;
    }
    // Mevcut sayfa parlaklığını ölçmeden önce kendi stilimizi kaldır
    removeStyle();
    const pageIsDark = detectPageDark();
    const wantDark = mode === 'dark';
    if (wantDark === pageIsDark) {
      ensureStyle(`:root { color-scheme: ${mode} !important; }`);
    } else {
      ensureStyle(buildInvertCss(mode));
    }
  }

  function applyTheme(mode) {
    const next = mode === 'light' || mode === 'dark' ? mode : 'auto';
    currentMode = next;
    if (isYT) applyYouTube(next);
    else applyGeneric(next);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== MSG_APPLY) return false;
    applyTheme(msg.mode);
    sendResponse({ ok: true, mode: currentMode });
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STORE_KEY]) return;
    const map = changes[STORE_KEY].newValue || {};
    applyTheme(map[host] || 'auto');
  });

  chrome.storage.local.get([STORE_KEY]).then(
    (raw) => {
      const map = raw && raw[STORE_KEY] ? raw[STORE_KEY] : {};
      if (map[host] === 'light' || map[host] === 'dark') {
        applyTheme(map[host]);
      }
    },
    () => {},
  );
})();
