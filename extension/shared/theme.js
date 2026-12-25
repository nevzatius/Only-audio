// Paylaşılan sayfa teması (aydınlık/karanlık) yardımcıları.

export const THEME_STORE_KEY = 'siteThemes';
export const THEME_SCRIPT_ID = 'oa-theme-sites';

export const THEME_MSG = Object.freeze({
  SET: 'oa-theme:set',
  APPLY: 'oa-theme:apply',
});

const VALID_MODES = new Set(['light', 'dark']);
const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/;

export function themeHostFromUrl(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch (_e) {
    return '';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  const host = u.hostname.toLowerCase();
  return HOST_RE.test(host) ? host : '';
}

export function isYouTubeHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'youtube.com' || h.endsWith('.youtube.com');
}

export function normalizeSiteThemes(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, val] of Object.entries(raw)) {
    const host = String(key).toLowerCase();
    if (HOST_RE.test(host) && VALID_MODES.has(val)) {
      out[host] = val;
    }
  }
  return out;
}

// rgb(r, g, b) / rgba(r, g, b, a) değerinden sayfa arka planının koyu olup olmadığını belirler.
// Saydam (alpha === 0) ise null döner.
export function isDarkColor(rgbStr) {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(String(rgbStr || '').trim());
  if (!m) return null;
  if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
  const r = Number(m[1]) / 255;
  const g = Number(m[2]) / 255;
  const b = Number(m[3]) / 255;
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance < 0.45;
}
