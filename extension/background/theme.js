// Sayfa teması (aydınlık/karanlık) service worker yöneticisi.
// İzinli sitelerde kaydedilen temayı sayfa yenilendiğinde otomatik uygular.
import { THEME_MSG, THEME_SCRIPT_ID, THEME_STORE_KEY, normalizeSiteThemes } from '../shared/theme.js';

function fromExtensionPage(sender) {
  return sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
}

async function readSiteThemes() {
  const raw = await chrome.storage.local.get([THEME_STORE_KEY]);
  return normalizeSiteThemes(raw[THEME_STORE_KEY]);
}

export async function syncThemeScripts() {
  try {
    const map = await readSiteThemes();
    const matches = [];
    for (const host of Object.keys(map)) {
      const pattern = '*://' + host + '/*';
      let granted = false;
      try {
        granted = await chrome.permissions.contains({ origins: [pattern] });
      } catch (_e) {}
      if (granted) matches.push(pattern);
    }

    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [THEME_SCRIPT_ID] });
    if (existing.length > 0) {
      await chrome.scripting.unregisterContentScripts({ ids: [THEME_SCRIPT_ID] });
    }
    if (matches.length > 0) {
      await chrome.scripting.registerContentScripts([
        {
          id: THEME_SCRIPT_ID,
          js: ['content/theme.js'],
          matches,
          runAt: 'document_end',
        },
      ]);
    }
  } catch (err) {
    console.warn('[only-audio] tema betiği senkronlanamadı:', err);
  }
}

async function setSiteTheme(tabId, host, mode) {
  const map = await readSiteThemes();
  if (mode === 'light' || mode === 'dark') map[host] = mode;
  else delete map[host];
  await chrome.storage.local.set({ [THEME_STORE_KEY]: map });
  await syncThemeScripts();

  if (typeof tabId === 'number') {
    let applied = false;
    try {
      await chrome.tabs.sendMessage(tabId, { type: THEME_MSG.APPLY, mode });
      applied = true;
    } catch (_e) {}
    if (!applied) {
      try {
        await chrome.scripting.executeScript({ target: { tabId }, files: ['content/theme.js'] });
        await chrome.tabs.sendMessage(tabId, { type: THEME_MSG.APPLY, mode });
        applied = true;
      } catch (_e) {}
    }
    return { ok: true, applied };
  }
  return { ok: true, applied: false };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== THEME_MSG.SET) return false;
  if (!fromExtensionPage(sender) || typeof msg.host !== 'string' || !msg.host) return false;
  setSiteTheme(msg.tabId, msg.host, msg.mode).then(sendResponse, () => sendResponse({ ok: false }));
  return true;
});
