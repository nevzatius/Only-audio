// Popup "Sayfa teması" bölümü: aktif sekmede aydınlık/karanlık tema geçişi.
import { THEME_MSG, THEME_STORE_KEY, normalizeSiteThemes, themeHostFromUrl } from '../shared/theme.js';

const hostEl = document.getElementById('theme-host');
const msgEl = document.getElementById('theme-msg');
const btns = {
  auto: document.getElementById('theme-auto'),
  light: document.getElementById('theme-light'),
  dark: document.getElementById('theme-dark'),
};

let activeTabId = null;
let activeHost = '';
let currentMode = 'auto';

function showMsg(text) {
  msgEl.textContent = text;
  msgEl.hidden = !text;
}

function render() {
  hostEl.textContent = activeHost || '—';
  const disabled = !activeHost || typeof activeTabId !== 'number';
  for (const [mode, btn] of Object.entries(btns)) {
    const active = mode === currentMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.disabled = disabled;
  }
}

async function applyMode(mode) {
  if (!activeHost || typeof activeTabId !== 'number') return;
  currentMode = mode;
  render();
  showMsg('');
  try {
    const res = await chrome.runtime.sendMessage({
      type: THEME_MSG.SET,
      tabId: activeTabId,
      host: activeHost,
      mode,
    });
    if (!res || !res.ok) {
      showMsg('Tema bu sayfada uygulanamadı.');
    }
  } catch (_e) {
    showMsg('Tema bu sayfada uygulanamadı.');
  }
}

async function load() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && typeof tab.id === 'number') {
      activeTabId = tab.id;
      activeHost = themeHostFromUrl(tab.url);
    }
  } catch (_e) {}

  if (!activeHost) {
    currentMode = 'auto';
    render();
    showMsg('Bu sayfada tema değiştirilemez.');
    return;
  }

  try {
    const raw = await chrome.storage.local.get([THEME_STORE_KEY]);
    const map = normalizeSiteThemes(raw[THEME_STORE_KEY]);
    currentMode = map[activeHost] || 'auto';
  } catch (_e) {
    currentMode = 'auto';
  }
  showMsg('');
  render();
}

export function initTheme() {
  for (const [mode, btn] of Object.entries(btns)) {
    btn.addEventListener('click', () => applyMode(mode));
  }
  load();
}
