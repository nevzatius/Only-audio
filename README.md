# Only Audio

**English | [Türkçe](#türkçe)**

---

## English

An MV3 extension for Brave (and other Chromium browsers) that plays only the audio of YouTube, Twitch and Kick streams, so the video is neither downloaded nor decoded. It also has a tab volume controller, a page theme switch and a media download tab.

### Why

Chromium stops decoding video in a hidden tab after about 10 seconds but keeps downloading it. This extension asks the site for audio only, so both the download and the decoding stop. Measured on a visible tab, 60 s window, 2 runs each (details: [docs/results.md](docs/results.md)):

| Site | Network (KB/s) off → on | Decoded frames off → on | Renderer CPU off → on |
|---|---|---|---|
| YouTube VOD | ~112 → ~33 (~3.4x less) | 1809 → 0 | ~17% → ~4% |
| Twitch | ~400 → ~34 (~12x less) | ~3600 → 0 | ~37% → ~32% |
| Kick | ~440 → ~30 (~14x less) | ~3600 → 0 | ~56% → ~50% |

Memory savings are modest: about 10–15% of renderer memory, and run-to-run variation is as large as the difference, so treat it as approximate. Most of a tab's memory is the page itself (JS heap, DOM, player UI), which stays regardless of whether video is fetched.

Not measured: hidden tabs (the test environment never hid a tab), ads, Premium accounts, embedded players. Only tested on Brave (Chromium 120+).

### Supported sites

| Site | Method | True audio-only? | Fallback |
|---|---|---|---|
| YouTube (VOD) | `audio_only` player variable hook in the page context; SABR sends audio only | Yes | 144p |
| YouTube (live) | The hook breaks live playback, so it is not used | No, fallback only | 144p |
| Twitch (live) | `declarativeNetRequest` adds `allow_audio_only=true` to the playlist request + `audio_only` quality in the player | Yes | 160p |
| Kick (live) | Same approach on the IVS playback request | Yes | 160p |
| Other sites (you add them) | Generic adapter: hides `<video>`, shows a cover | No. Download and decoding continue; limited benefit | Best effort |

YouTube live: the 144p fallback cuts network by ~42% (90 → ~51 KB/s) but video is still decoded, and CPU and JS heap are slightly higher than with the extension off. If CPU or memory matter more than bandwidth, turn the extension off for live streams.

The YouTube, Twitch and Kick paths rely on undocumented site internals and can break when the sites change; the fallback then applies. See [docs/recon.md](docs/recon.md).

### Install

1. Get the extension folder: either download `audio-only-v0.5.0.zip` from the [Releases](../../releases) page and **unzip it**, or clone this repo and use its [extension/](extension/) folder.
2. Open `brave://extensions` (or `chrome://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the unzipped folder (or `extension/`), i.e. the one containing `manifest.json`.

The browser reads the extension from that folder; moving or deleting it removes the extension.

### Usage

- Open a supported site; audio-only starts automatically while the extension is on. Tabs that were already open need a reload after toggling. (The volume controller below works independently of the master switch.)
- The toolbar popup has a master switch and per-site switches (YouTube / Twitch / Kick).
- **Add a site:** open the page, click the extension icon, press **Add this site**, and grant the permission the browser asks for. Reload the page. Remove it with **Remove this site** or from the list in the popup. Built-in sites and non-http(s) pages cannot be added.
- **Back to video:** the cover that replaces the player has a **Back to video** button that restores the normal player.
- **Tab volume controller:** the **Volume** section of the popup lists tabs that are playing sound, muted tabs and tabs you have set a level for. Each row has the favicon, the title (click it to switch to that tab), a 0–100 slider and a mute button. The slider sets `volume` on every `<video>`/`<audio>` in the tab (including ones added later) and re-applies it if the site changes it; the value lasts until the tab is closed. Muting uses the browser's tab mute, which works on every site. The slider only works on YouTube, Twitch, Kick and sites you added; other tabs show it disabled, and their title and address are hidden unless you press **Show tab names**, which asks for the optional `tabs` permission (used only to list the name and icon of tabs that play sound; nothing is stored or sent). Revoking the permission restores the hidden-names behavior. Setting a level of 100% hands control back to the site's own volume bar. Boosting above 100% is not supported.
- **Page theme:** the **Sayfa teması** section switches the current page between default, light and dark. The choice is stored per site and re-applied after a reload on YouTube, Twitch, Kick and sites you added; elsewhere it lasts until the page reloads.
- **Download tab:** the **İndir** tab of the popup lists media found in the current page or in open YouTube tabs, and saves it as audio or video. It handles YouTube, direct media files (MP4, WebM, MP3, …) and HLS (`.m3u8`) streams. HLS downloads run in a separate tab that must stay open. To find media in players embedded from other domains, it asks once for access to all sites; this is optional and can be revoked in the browser's extension settings. Only download content you own or have permission to download; a site's terms may forbid it.

The popup is in Turkish only.

### Known limits

Details in [docs/known-issues.md](docs/known-issues.md).

- YouTube live is not true audio-only (see above).
- On Twitch and Kick the network difference between `audio_only` and 160p is small (~15%); the real gain is that decoding stops.
- Twitch may occasionally stall after the switch to `audio_only`; the extension waits 5 s of playback before switching.
- Kick may show a Cloudflare bot check to automated browsers; this affects the tests, not the extension.
- Volume controller: only the top frame of a page is controlled (not embedded iframe players), and a level below 100% overrides the site's own volume bar.
- Downloads: DRM-protected video, DASH (`.mpd`) and YouTube live are not supported. YouTube video is limited to streams that already contain both picture and sound, so high resolutions are usually missing and some videos offer audio only. HLS files are assembled in memory and saved as `.ts` or `.mp4`.

### Tests

```
npm install      # Playwright and eslint; no browser download
npm test         # npx playwright test
npm run lint
```

Tests use the system Brave (`C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe`), started outside Playwright with `--remote-debugging-port` and attached via `chromium.connectOverCDP`. Each run uses a separate temporary `--user-data-dir` that is deleted afterwards; your real profile is not touched. Tests need network access to the live sites. The volume tests play a very quiet tone from a local page (the browser must not be muted for Chromium to report a tab as audible).

Packaging: `powershell -File scripts/package.ps1` creates `dist/audio-only-v<version>.zip`.

### Credits and license

Thanks to [ganeshkumar269/audio-only-for-youtube](https://github.com/ganeshkumar269/audio-only-for-youtube) for the YouTube audio-only hook idea; see [THIRD_PARTY.md](THIRD_PARTY.md). License: [MIT](LICENSE).

---

## Türkçe

Brave (ve diğer Chromium tabanlı tarayıcılar) için MV3 uzantısı: YouTube, Twitch ve Kick'te yalnız sesi oynatır; video ne indirilir ne çözülür. Ayrıca sekme ses kontrolcüsü, sayfa teması ve medya indirme sekmesi içerir.

### Neden

Chromium gizli sekmede video çözmeyi ~10 sn sonra durdurur ama indirmeye devam eder. Bu uzantı siteden yalnız ses ister; böylece hem indirme hem çözme durur. Görünür sekmede, 60 sn pencerede, her koşul 2 tekrar ölçüldü (ayrıntı: [docs/results.md](docs/results.md)):

| Site | Ağ (KB/sn) kapalı → açık | Çözülen kare kapalı → açık | Renderer CPU kapalı → açık |
|---|---|---|---|
| YouTube VOD | ~112 → ~33 (~3,4× az) | 1809 → 0 | ~%17 → ~%4 |
| Twitch | ~400 → ~34 (~12× az) | ~3600 → 0 | ~%37 → ~%32 |
| Kick | ~440 → ~30 (~14× az) | ~3600 → 0 | ~%56 → ~%50 |

Bellek kazancı mütevazı: renderer belleğinde yaklaşık %10–15; tekrarlar arası oynaklık farkın kendisi kadar büyük, bu yüzden yaklaşık sayın. Bir sekmenin belleğinin çoğu sayfanın kendisidir (JS yığını, DOM, oynatıcı arayüzü) ve video indirilse de indirilmese de kalır.

Ölçülmeyenler: gizli sekme (ölçüm ortamında sekme gizlenemedi), reklamlar, Premium hesap, gömülü oynatıcı. Yalnız Brave'de (Chromium 120+) denendi.

### Desteklenen siteler

| Site | Yol | Gerçek yalnız ses mi? | Fallback |
|---|---|---|---|
| YouTube (VOD) | Sayfa bağlamında `audio_only` player değişkeni kancası; SABR yalnız ses gönderir | Evet | 144p |
| YouTube (canlı) | Kanca canlı oynatmayı bozduğu için kullanılmaz | Hayır, yalnız fallback | 144p |
| Twitch (canlı) | `declarativeNetRequest` ile playlist isteğine `allow_audio_only=true` + oynatıcıda `audio_only` kalitesi | Evet | 160p |
| Kick (canlı) | IVS playback isteğinde aynı yaklaşım | Evet | 160p |
| Diğer siteler (siz eklersiniz) | Genel adaptör: `<video>` gizlenir, kapak gösterilir | Hayır. İndirme ve çözme sürer; kazanç sınırlı | En iyi çaba |

YouTube canlı: 144p fallback ağı ~%42 azaltır (90 → ~51 KB/sn) ama video yine çözülür; CPU ve JS yığını uzantı kapalıyken olduğundan biraz yüksektir. Bant genişliğinden çok CPU/bellek önemliyse canlı yayınlarda uzantıyı kapatın.

YouTube, Twitch ve Kick yolları belgelenmemiş site iç yapılarına dayanır; site güncellenince kırılabilir, o durumda fallback devreye girer. Bkz. [docs/recon.md](docs/recon.md).

### Kurulum

1. Uzantı klasörünü edinin: [Releases](../../releases) sayfasından `audio-only-v0.5.0.zip` dosyasını indirip **açın**, ya da depoyu klonlayıp [extension/](extension/) klasörünü kullanın.
2. `brave://extensions` (veya `chrome://extensions`) adresini açın.
3. **Geliştirici modu**nu açın.
4. **Paketlenmemiş öğe yükle**'ye tıklayıp zip'ten çıkan klasörü (ya da `extension/`) seçin; içinde `manifest.json` olan klasör.

Tarayıcı uzantıyı bu klasörden okur; klasörü silerseniz veya taşırsanız uzantı kaybolur.

### Kullanım

- Desteklenen bir siteyi açın; uzantı açıkken yalnız ses otomatik başlar. Önceden açık sekmeler, uzantıyı açıp kapattıktan sonra yenilenmelidir. (Aşağıdaki ses kontrolcüsü ana anahtardan bağımsız çalışır.)
- Araç çubuğu popup'ında ana anahtar ve site anahtarları (YouTube / Twitch / Kick) bulunur.
- **Site ekleme:** sayfayı açın, uzantı simgesine tıklayın, **Bu siteyi ekle**'ye basın ve tarayıcının istediği izni verin. Sayfayı yenileyin. Kaldırmak için **Bu siteyi kaldır** ya da popup'taki listeden **Kaldır**. Yerleşik siteler ve http/https dışı sayfalar eklenemez.
- **Videoya dön:** oynatıcının yerini alan kapaktaki **Videoya dön** düğmesi normal oynatıcıyı geri getirir.
- **Sekme ses kontrolcüsü:** popup'taki **Ses** bölümü, ses çalan sekmeleri, sessize alınmış sekmeleri ve düzeyini ayarladığınız sekmeleri listeler. Her satırda favicon, başlık (tıklayınca o sekmeye geçer), 0–100 kaydırıcı ve sessize alma düğmesi vardır. Kaydırıcı, sekmedeki tüm `<video>`/`<audio>` öğelerinin `volume` değerini ayarlar (sonradan eklenenler dahil) ve site değiştirirse yeniden uygular; değer sekme kapanana kadar korunur. Sessize alma tarayıcının sekme susturmasını kullanır ve her sitede çalışır. Kaydırıcı yalnız YouTube, Twitch, Kick ve eklediğiniz sitelerde çalışır; diğer sekmelerde devre dışı görünür ve başlık ve adresleri, **Sekme adlarını göster** düğmesiyle isteğe bağlı `tabs` izni verilmedikçe gizlidir (izin yalnız ses çalan sekmelerin adını ve simgesini listelemek için kullanılır; hiçbir veri kaydedilmez/gönderilmez). İzin geri alınırsa eski davranışa dönülür. %100'e getirmek kontrolü sitenin kendi ses çubuğuna geri verir. %100 üstüne yükseltme desteklenmez.
- **Sayfa teması:** popup'taki **Sayfa teması** bölümü geçerli sayfayı varsayılan, aydınlık ya da karanlık yapar. Seçim site bazında saklanır; YouTube, Twitch, Kick ve eklediğiniz sitelerde yenilemeden sonra yeniden uygulanır, diğer sitelerde sayfa yenilenene kadar sürer.
- **İndir sekmesi:** popup'taki **İndir** sekmesi, geçerli sayfada ya da açık YouTube sekmelerinde bulunan medyayı listeler ve ses veya video olarak kaydeder. YouTube, doğrudan medya dosyaları (MP4, WebM, MP3 vb.) ve HLS (`.m3u8`) akışlarını destekler. HLS indirmesi ayrı bir sekmede çalışır; bu sekme açık kalmalıdır. Başka alan adından gömülü oynatıcılardaki medyayı bulmak için bir kez tüm sitelere erişim izni ister; izin isteğe bağlıdır ve tarayıcının uzantı ayarlarından geri alınabilir. Yalnız size ait ya da indirme izniniz olan içeriği indirin; sitenin koşulları indirmeyi yasaklıyor olabilir.

### Bilinen sınırlar

Ayrıntı: [docs/known-issues.md](docs/known-issues.md).

- YouTube canlı gerçek yalnız ses değildir (yukarıya bakın).
- Twitch ve Kick'te `audio_only` ile 160p arasındaki ağ farkı küçüktür (~%15); asıl kazanç çözmenin durmasıdır.
- Twitch'te oynatıcı `audio_only` geçişinden sonra ara sıra duraklayabilir; uzantı geçişi oynatmanın ilk 5 sn'sinden sonra yapar.
- Kick, otomasyona Cloudflare bot kontrolü gösterebilir; bu uzantıyı değil testleri etkiler.
- Ses kontrolcüsü: yalnız sayfanın üst çerçevesi denetlenir (gömülü iframe oynatıcılar değil) ve %100 altı bir düzey sitenin kendi ses çubuğunu geçersiz kılar.
- İndirme: DRM korumalı video, DASH (`.mpd`) ve YouTube canlı desteklenmez. YouTube'da yalnız görüntü ve sesi birlikte içeren akışlar sunulur; bu yüzden yüksek çözünürlükler çoğunlukla bulunmaz, bazı videolarda yalnız ses çıkar. HLS dosyaları bellekte birleştirilir, `.ts` ya da `.mp4` olarak kaydedilir.

### Testler

```
npm install      # Playwright ve eslint; tarayıcı indirilmez
npm test         # npx playwright test
npm run lint
```

Testler sistemdeki Brave'i (`C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe`) Playwright dışında `--remote-debugging-port` ile başlatır ve `chromium.connectOverCDP` ile bağlanır. Her çalıştırma ayrı, geçici bir `--user-data-dir` kullanır ve sonunda siler; gerçek profilinize dokunulmaz. Testler canlı sitelere erişim gerektirir. Ses testleri yerel bir sayfadan çok kısık bir ton çalar (Chromium'un sekmeyi sesli sayması için tarayıcı sessize alınmamalıdır).

Paket: `powershell -File scripts/package.ps1` → `dist/audio-only-v<sürüm>.zip`.

### Teşekkür ve lisans

YouTube'da yalnız ses kancası fikri için [ganeshkumar269/audio-only-for-youtube](https://github.com/ganeshkumar269/audio-only-for-youtube) projesine teşekkürler; ayrıntı: [THIRD_PARTY.md](THIRD_PARTY.md). Lisans: [MIT](LICENSE).
