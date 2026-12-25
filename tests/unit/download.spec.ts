import { test, expect } from '@playwright/test';
import {
  DOWNLOAD_DEFAULTS,
  normalizeDownloadPrefs,
  extractYouTubeVideoId,
  thumbnailUrlFor,
  cleanYouTubeTitle,
  sanitizeFilename,
  formatBytes,
  formatDuration,
  pickDefaultVideoTab,
  parseStreamsFromPlayerResponse,
  parseGenericMediaCandidates,
} from '../../extension/shared/download.js';
import { parseM3u8, buildAesIv, stripLeadingTsGarbage } from '../../extension/shared/hls.js';

test('normalizeDownloadPrefs: geçersiz değerler varsayılana döner', () => {
  expect(normalizeDownloadPrefs(undefined)).toEqual(DOWNLOAD_DEFAULTS);
  expect(normalizeDownloadPrefs(null)).toEqual(DOWNLOAD_DEFAULTS);
  expect(normalizeDownloadPrefs({ mode: 'gif', saveAs: 'evet' })).toEqual(DOWNLOAD_DEFAULTS);
  expect(normalizeDownloadPrefs({ mode: 'video', saveAs: true })).toEqual({ mode: 'video', saveAs: true });
});

test('extractYouTubeVideoId: watch, shorts, live, embed, music ve youtu.be adreslerini tanır', () => {
  expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s')).toBe('dQw4w9WgXcQ');
  expect(extractYouTubeVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
  expect(extractYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share')).toBe('dQw4w9WgXcQ');
  expect(extractYouTubeVideoId('https://www.youtube.com/live/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
  expect(extractYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
  expect(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe('dQw4w9WgXcQ');

  expect(extractYouTubeVideoId('https://www.youtube.com/')).toBeNull();
  expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=kisa')).toBeNull();
  expect(extractYouTubeVideoId('https://example.com/watch?v=dQw4w9WgXcQ')).toBeNull();
  expect(extractYouTubeVideoId('chrome://extensions')).toBeNull();
  expect(extractYouTubeVideoId('')).toBeNull();
});

test('thumbnailUrlFor ve cleanYouTubeTitle', () => {
  expect(thumbnailUrlFor('dQw4w9WgXcQ')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg');
  expect(thumbnailUrlFor('')).toBe('');
  expect(cleanYouTubeTitle('(3) Harika Şarkı - YouTube')).toBe('Harika Şarkı');
  expect(cleanYouTubeTitle('Canlı Ders - YouTube Music')).toBe('Canlı Ders');
  expect(cleanYouTubeTitle(' - YouTube')).toBe('YouTube Videosu');
});

test('sanitizeFilename ve formatBytes', () => {
  expect(sanitizeFilename('Test: Video / 2026? *', 'm4a')).toBe('Test Video 2026.m4a');
  expect(sanitizeFilename('... ', 'MP4')).toBe('youtube-video.mp4');
  expect(formatBytes(0)).toBe('');
  expect(formatBytes(51200)).toBe('50 KB');
  expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
});

test('pickDefaultVideoTab: önce aktif, sonra ses çalan, sonra ilk sekmeyi seçer', () => {
  const t1 = { id: 1, audible: false };
  const t2 = { id: 2, audible: true };
  const t3 = { id: 3, audible: false };
  expect(pickDefaultVideoTab([t1, t2, t3], 3)).toBe(t3);
  expect(pickDefaultVideoTab([t1, t2, t3], 99)).toBe(t2);
  expect(pickDefaultVideoTab([t1, t3], 99)).toBe(t1);
  expect(pickDefaultVideoTab([], 1)).toBeNull();
});

test('parseStreamsFromPlayerResponse: doğrudan ses ve birleşik video akışlarını sıralar', () => {
  const parsed = parseStreamsFromPlayerResponse({
    videoDetails: { title: 'Deneme Videosu', isLiveContent: false, isLive: false },
    streamingData: {
      formats: [
        { itag: 18, url: 'https://r1.googlevideo.com/v360', mimeType: 'video/mp4; codecs="avc1"', qualityLabel: '360p', height: 360, bitrate: 500000, contentLength: '10485760' },
        { itag: 22, url: 'https://r1.googlevideo.com/v720', mimeType: 'video/mp4; codecs="avc1"', qualityLabel: '720p', height: 720, bitrate: 1500000, contentLength: '20971520' },
        { itag: 99, signatureCipher: 's=abc', mimeType: 'video/mp4' },
      ],
      adaptiveFormats: [
        { itag: 251, url: 'https://r1.googlevideo.com/a251', mimeType: 'audio/webm; codecs="opus"', bitrate: 160000, contentLength: '4194304' },
        { itag: 140, url: 'https://r1.googlevideo.com/a140', mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 130000, contentLength: '3145728' },
        { itag: 139, url: 'https://r1.googlevideo.com/a139', mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 50000, contentLength: '1048576' },
      ],
    },
  });

  expect(parsed.isLive).toBe(false);
  expect(parsed.title).toBe('Deneme Videosu');
  expect(parsed.video.map((v) => v.itag)).toEqual([22, 18]);
  expect(parsed.audio.map((a) => a.itag)).toEqual([140, 139, 251]); // M4A önce, yüksek bitrate önce
  expect(parsed.audio[0].label).toContain('M4A');
  expect(parsed.video[0].label).toContain('720p MP4');
});

test('formatDuration ve parseGenericMediaCandidates: diğer sitelerden gelen medya adaylarını ayıklar', () => {
  expect(formatDuration(0)).toBe('');
  expect(formatDuration(125)).toBe('2:05');
  expect(formatDuration(3665)).toBe('1:01:05');

  const res = parseGenericMediaCandidates([
    { url: 'blob:https://example.com/123', kind: 'video' },
    { url: 'https://cdn.example.com/live/master.m3u8', kind: 'video' },
    { url: 'https://cdn.example.com/clip-720.mp4?token=1', kind: 'video', height: 720, duration: 95, poster: 'https://cdn.example.com/p.jpg' },
    { url: 'https://cdn.example.com/clip-720.mp4?token=1', kind: 'video', height: 0, duration: 0 }, // yinelenen, daha az meta
    { url: 'https://cdn.example.com/clip-1080.webm', kind: 'video', height: 1080, duration: 95 },
    { url: 'https://cdn.example.com/podcast.mp3', kind: 'audio', duration: 300, size: 5 * 1024 * 1024 },
    { url: 'https://site.example.com/player.php?id=5', kind: 'video' }, // sahte HTML/PHP adresi elenmeli
    { url: 'https://site.example.com/embed.html', kind: 'video', mimeType: 'text/html' }, // text/html elenmeli
  ]);

  expect(res.hasBlobOrStream).toBe(true);
  expect(res.poster).toBe('https://cdn.example.com/p.jpg');
  expect(res.hls).toEqual([{ url: 'https://cdn.example.com/live/master.m3u8', playlistText: '', referer: '' }]);
  expect(res.video.map((v) => v.height)).toEqual([1080, 720]);
  expect(res.video[0].label).toContain('1080p • WEBM • 1:35');
  expect(res.audio).toHaveLength(1);
  expect(res.audio[0].ext).toBe('mp3');
  expect(res.audio[0].label).toContain('MP3 • 5:00 • 5.0 MB');
});

test('parseM3u8: master ve medya oynatma listelerini, AES-128 ve fMP4 haritasını ayrıştırır', () => {
  const master = parseM3u8(
    [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480',
      '480/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080',
      '1080/index.m3u8',
    ].join('\n'),
    'https://cdn.example.com/video/master.m3u8',
  );
  expect(master.isMaster).toBe(true);
  expect(master.variants.map((v) => v.height)).toEqual([1080, 480]);
  expect(master.variants[0].url).toBe('https://cdn.example.com/video/1080/index.m3u8');

  const media = parseM3u8(
    [
      '#EXTM3U',
      '#EXT-X-MEDIA-SEQUENCE:5',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000001',
      '#EXTINF:6.0,',
      'seg1.ts',
      '#EXTINF:4.5,',
      'seg2.ts',
      '#EXT-X-ENDLIST',
    ].join('\n'),
    'https://cdn.example.com/video/1080/index.m3u8',
  );
  expect(media.isMaster).toBe(false);
  expect(media.ext).toBe('ts');
  expect(media.encrypted).toBe(true);
  expect(media.unsupportedEncryption).toBe(false);
  expect(media.segments).toHaveLength(2);
  expect(media.segments[0].seq).toBe(5);
  expect(media.segments[0].url).toBe('https://cdn.example.com/video/1080/seg1.ts');
  expect(media.segments[0].key?.uri).toBe('https://cdn.example.com/video/1080/key.bin');
  expect(media.totalDuration).toBeCloseTo(10.5);

  const ivFromHex = buildAesIv('0x01', 99);
  expect(ivFromHex[15]).toBe(1);
  const ivFromSeq = buildAesIv('', 5);
  expect(ivFromSeq[15]).toBe(5);
});

test('stripLeadingTsGarbage: sahte PNG/başlık baytlarını atar, geçerli TS ve fMP4\'e dokunmaz', () => {
  // 12 bayt sahte başlık + 2 geçerli 188 baytlık MPEG-TS paketi
  const fakePngTs = new Uint8Array(12 + 188 * 2);
  fakePngTs[0] = 0x89; // sahte PNG
  fakePngTs[12] = 0x47;
  fakePngTs[12 + 188] = 0x47;
  const cleaned = stripLeadingTsGarbage(fakePngTs);
  expect(cleaned.byteLength).toBe(188 * 2);
  expect(cleaned[0]).toBe(0x47);

  // Zaten geçerli TS değişmemeli
  const validTs = new Uint8Array(188 * 2);
  validTs[0] = 0x47;
  validTs[188] = 0x47;
  expect(stripLeadingTsGarbage(validTs)).toBe(validTs);

  // fMP4 kutusu (ftyp) değişmemeli
  const fmp4 = new Uint8Array(300);
  fmp4.set([0x66, 0x74, 0x79, 0x70], 4); // 'ftyp'
  expect(stripLeadingTsGarbage(fmp4)).toBe(fmp4);
});
