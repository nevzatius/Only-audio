// Salt-okunur HLS (#EXTM3U) yakalayıcı (MAIN world, allFrames).
// DBX Pro gibi gizlenmiş (.txt/.png/arraybuffer/blob) m3u8 oynatma listelerini isteği değiştirmeden yakalar.
(() => {
  if (window.__oaHlsSniffLoaded) return;
  window.__oaHlsSniffLoaded = true;

  const SOURCE = 'only-audio/hls-sniff';
  const MAX_PLAYLIST_BYTES = 512 * 1024;
  const EXTM3U_MAGIC = [0x23, 0x45, 0x58, 0x54, 0x4d, 0x33, 0x55]; // #EXTM3U
  const seen = new Set();

  function report(url, text) {
    if (typeof text !== 'string') return;
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('#EXTM3U')) return;
    const key = (url || '') + '|' + trimmed.length;
    if (seen.has(key)) return;
    seen.add(key);
    if (seen.size > 40) seen.clear();
    try {
      window.postMessage(
        {
          source: SOURCE,
          url: url || location.href,
          playlistText: trimmed,
          referer: location.href,
        },
        '*',
      );
    } catch (_e) {}
  }

  function decodeIfM3u8Buffer(buf) {
    if (!buf || buf.byteLength < 7 || buf.byteLength > MAX_PLAYLIST_BYTES) return '';
    const bytes = new Uint8Array(buf);
    let offset = 0;
    while (offset < Math.min(bytes.length, 16) && (bytes[offset] <= 0x20 || bytes[offset] === 0xef || bytes[offset] === 0xbb || bytes[offset] === 0xbf)) {
      offset++;
    }
    if (offset + 7 > bytes.length) return '';
    for (let i = 0; i < 7; i++) {
      if (bytes[offset + i] !== EXTM3U_MAGIC[i]) return '';
    }
    try {
      return new TextDecoder('utf-8').decode(bytes);
    } catch (_e) {
      return '';
    }
  }

  // 1) fetch() yanıtlarını (sahte MIME tipleri dahil, küçük yanıtlar) gözle
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const promise = origFetch.apply(this, args);
      try {
        const reqUrl = typeof args[0] === 'string'
          ? args[0]
          : (args[0] && typeof args[0].url === 'string' ? args[0].url : '');
        promise.then(
          (res) => {
            try {
              if (!res || !res.ok || res.type === 'opaque') return;
              const cl = Number(res.headers && res.headers.get('content-length')) || 0;
              if (cl > MAX_PLAYLIST_BYTES) return;
              const ct = String((res.headers && res.headers.get('content-type')) || '').toLowerCase();
              if (
                ct.startsWith('video/') ||
                ct.startsWith('font/') ||
                ct.includes('css') ||
                ct.includes('javascript')
              ) {
                return;
              }
              res.clone().arrayBuffer().then((buf) => {
                const txt = decodeIfM3u8Buffer(buf);
                if (txt) report(res.url || reqUrl, txt);
              }, () => {});
            } catch (_e) {}
          },
          () => {},
        );
      } catch (_e) {}
      return promise;
    };
  }

  // 2) XMLHttpRequest yanıtlarını gözle (text ve arraybuffer — Hls.js / JWPlayer / Video.js)
  const origOpen = window.XMLHttpRequest && window.XMLHttpRequest.prototype.open;
  const origSend = window.XMLHttpRequest && window.XMLHttpRequest.prototype.send;
  if (typeof origOpen === 'function' && typeof origSend === 'function') {
    window.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__oaUrl = typeof url === 'string' ? url : String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    window.XMLHttpRequest.prototype.send = function (...args) {
      this.addEventListener('load', () => {
        try {
          const url = this.responseURL || this.__oaUrl;
          if (!this.responseType || this.responseType === 'text') {
            const txt = typeof this.responseText === 'string' ? this.responseText : '';
            if (txt.length > 20 && txt.length <= MAX_PLAYLIST_BYTES && txt.trimStart().startsWith('#EXTM3U')) {
              report(url, txt);
            }
          } else if (this.responseType === 'arraybuffer' && this.response) {
            const txt = decodeIfM3u8Buffer(this.response);
            if (txt) report(url, txt);
          }
        } catch (_e) {}
      });
      return origSend.apply(this, args);
    };
  }

  // 3) JS içinde oluşturulup URL.createObjectURL(blob) ile oynatıcıya verilen M3U8'leri yakala
  const origCreateUrl = URL.createObjectURL;
  if (typeof origCreateUrl === 'function') {
    URL.createObjectURL = function (obj) {
      const blobUrl = origCreateUrl.call(this, obj);
      try {
        if (obj instanceof Blob && obj.size > 20 && obj.size <= MAX_PLAYLIST_BYTES) {
          obj.slice(0, 16).text().then((head) => {
            if (head.trimStart().startsWith('#EXTM3U')) {
              obj.text().then((txt) => report(blobUrl, txt), () => {});
            }
          }, () => {});
        }
      } catch (_e) {}
      return blobUrl;
    };
  }
})();
