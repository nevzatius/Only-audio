// İzole dünya köprüsü: MAIN world'de yakalanan gizli HLS (#EXTM3U) oynatma listelerini service worker'a iletir.
(() => {
  if (window.__oaHlsBridgeLoaded) return;
  window.__oaHlsBridgeLoaded = true;

  const SOURCE = 'only-audio/hls-sniff';
  const MSG_SNIFFED = 'oa-dl:hls-sniffed';

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || d.source !== SOURCE || typeof d.playlistText !== 'string') return;
    chrome.runtime
      .sendMessage({
        type: MSG_SNIFFED,
        url: typeof d.url === 'string' ? d.url : location.href,
        playlistText: d.playlistText,
        referer: typeof d.referer === 'string' ? d.referer : location.href,
      })
      .catch(() => {});
  });
})();
