// HLS (.m3u8) oynatma listesi ayrıştırıcısı: master (kalite listesi) ve medya (parça listesi).

function resolveUrl(rel, base) {
  try {
    return new URL(rel, base).toString();
  } catch (_e) {
    return '';
  }
}

// KEY=VALUE,KEY2="VALUE 2" biçimindeki öznitelikleri ayrıştırır.
export function parseAttrs(str) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    attrs[m[1]] = m[3] !== undefined ? m[3] : m[4];
  }
  return attrs;
}

export function parseM3u8(text, baseUrl) {
  const lines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF:'));
  if (isMaster) {
    const variants = [];
    let pending = null;
    for (const line of lines) {
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const a = parseAttrs(line.slice('#EXT-X-STREAM-INF:'.length));
        const bandwidth = Number(a.BANDWIDTH) || Number(a['AVERAGE-BANDWIDTH']) || 0;
        let width = 0;
        let height = 0;
        if (a.RESOLUTION) {
          const rm = /^(\d+)x(\d+)$/.exec(a.RESOLUTION);
          if (rm) {
            width = Number(rm[1]);
            height = Number(rm[2]);
          }
        }
        pending = { bandwidth, width, height };
      } else if (!line.startsWith('#') && pending) {
        const url = resolveUrl(line, baseUrl);
        if (url) {
          const kbps = Math.round(pending.bandwidth / 1000);
          const q = pending.height > 0 ? pending.height + 'p' : (kbps ? kbps + ' kbps' : 'HLS');
          variants.push({
            url,
            bandwidth: pending.bandwidth,
            width: pending.width,
            height: pending.height,
            shortTag: q,
            label: `${q} • HLS${kbps ? ' (' + kbps + ' kbps)' : ''}`,
          });
        }
        pending = null;
      }
    }
    variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
    return { isMaster: true, variants };
  }

  // Medya oynatma listesi (parçalar)
  const segments = [];
  let mediaSequence = 0;
  let currentDuration = 0;
  let currentKey = null; // { method, uri, iv }
  let initSegmentUrl = '';
  let unsupportedEncryption = false;
  let totalDuration = 0;
  let hasEndList = false;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length)) || 0;
    } else if (line.startsWith('#EXT-X-ENDLIST')) {
      hasEndList = true;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const a = parseAttrs(line.slice('#EXT-X-MAP:'.length));
      if (a.URI) initSegmentUrl = resolveUrl(a.URI, baseUrl);
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const a = parseAttrs(line.slice('#EXT-X-KEY:'.length));
      const method = (a.METHOD || 'NONE').toUpperCase();
      if (method === 'NONE') {
        currentKey = null;
      } else if (method === 'AES-128' && a.URI) {
        currentKey = {
          method: 'AES-128',
          uri: resolveUrl(a.URI, baseUrl),
          iv: a.IV || '',
        };
      } else {
        unsupportedEncryption = true;
      }
    } else if (line.startsWith('#EXTINF:')) {
      const val = line.slice('#EXTINF:'.length).split(',')[0];
      currentDuration = parseFloat(val) || 0;
    } else if (!line.startsWith('#')) {
      const url = resolveUrl(line, baseUrl);
      if (url) {
        const seq = mediaSequence + segments.length;
        segments.push({
          url,
          duration: currentDuration,
          seq,
          key: currentKey ? { ...currentKey } : null,
        });
        totalDuration += currentDuration;
      }
      currentDuration = 0;
    }
  }

  const ext = initSegmentUrl ? 'mp4' : 'ts';
  return {
    isMaster: false,
    segments,
    initSegmentUrl,
    totalDuration,
    ext,
    hasEndList,
    encrypted: segments.some((s) => s.key !== null),
    unsupportedEncryption,
  };
}

// 16 baytlık AES-128 CBC IV üretir (playlist IV'si veya parça sıra numarası).
export function buildAesIv(ivHex, seqNumber) {
  const iv = new Uint8Array(16);
  if (typeof ivHex === 'string' && /^0x[0-9a-f]+$/i.test(ivHex)) {
    const clean = ivHex.slice(2).padStart(32, '0').slice(-32);
    for (let i = 0; i < 16; i++) {
      iv[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return iv;
  }
  const view = new DataView(iv.buffer);
  view.setUint32(12, seqNumber >>> 0, false);
  return iv;
}

// Bazı oynatıcılar (DBX Pro vb.) .ts parçalarının başına sahte PNG/JPG başlığı ekler.
// İlk geçerli MPEG-TS senkron baytını (0x47, 188 bayt sonra yine 0x47) bularak temizler.
export function stripLeadingTsGarbage(buf) {
  if (!(buf instanceof Uint8Array) || buf.byteLength < 189) return buf;
  // Zaten geçerli TS veya fMP4 kutusuysa dokunma
  if (buf[0] === 0x47 && buf[188] === 0x47) return buf;
  if (buf.byteLength >= 8) {
    const box = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
    if (box === 'ftyp' || box === 'moof' || box === 'styp' || box === 'sidx') return buf;
  }
  const limit = Math.min(buf.byteLength - 189, 2048);
  for (let i = 1; i <= limit; i++) {
    if (buf[i] === 0x47 && buf[i + 188] === 0x47) {
      if (i + 376 >= buf.byteLength || buf[i + 376] === 0x47) {
        return buf.subarray(i);
      }
    }
  }
  return buf;
}
