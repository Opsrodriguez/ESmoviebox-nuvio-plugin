# MovieBox Fast ES — Unified Nuvio Plugin (v1.5.2, Spanish-First)

Zero-server, **one-link**, **single-section** local plugin for **Nuvio** (`NuvioMobile`, `NuvioTV`, `NuvioTVSmart` webOS 5+/Tizen 5.5+, and `NuvioDesktop`).
Runs directly on your device using your own residential IP — no terminal, no PC server, no cloud hosting limits, **$0 forever**.

<sub>Forked from [Boss17536/moviebox-nuvio-plugin](https://github.com/Boss17536/moviebox-nuvio-plugin) (MIT License) with parallel **BeamCube 4K**, **Punkflix 4K**, and **VidRock** HLS support.</sub>

> **Want Even Faster Speed?** For faster stream lookups, full HLS/subtitle header proxying, RAM + SQLite WAL caching, and 4K/Anime support, use the self-hosted companion Rust addon: **[curatorofficial09-commits/Hell-Fast-addon](https://github.com/curatorofficial09-commits/Hell-Fast-addon)** (one-command install).
>
> **Network Speed Note:** Some movies or shows may not have 4K available depending on upstream sources. When 4K is available, high-bitrate streams can be slow or buffer depending on your internet speed (author's test connection was **400 Mbps**). On slower networks, choose a **1080p** or **720p** stream instead.

## Demo (Real-Time Playback Speed)

[![Hell-Fast Speed Demo](assets/demo-preview.gif)](assets/demo.mp4)

> Click the preview above to watch the **[full HD demo video with audio (`assets/demo.mp4`)](assets/demo.mp4)** — showing real-time stream lookups and instant 4K/1080p playback in Nuvio.

## Plugin Install Link (for Nuvio)

1. Open **Nuvio** → **Settings** → **Plugins** (or **Local Scrapers**)
2. Paste one of the links below and tap **Add** / **Refresh**:
   - **Direct manifest link** (available after this branch is pushed):
     ```text
     https://raw.githubusercontent.com/Opsrodriguez/ESmoviebox-nuvio-plugin/opsrodriguez-spanish-stream-search/manifest.json
     ```
   - **Repo base link** (if your Nuvio version asks for the repo root; available after this branch is pushed):
     ```text
     https://raw.githubusercontent.com/Opsrodriguez/ESmoviebox-nuvio-plugin/refs/heads/opsrodriguez-spanish-stream-search
     ```
3. You get **one single section (`MovieBox Fast ES`)** that puts streams explicitly identified as Spanish first, then keeps the original quality/provider ordering for other eligible streams.

## Spanish-First Stream Selection

- Spanish metadata labels such as `Spanish`, `Español`, `Castellano`, `Latino`, and language codes are recognized and ranked ahead of other streams.
- Other existing eligible languages remain available as fallbacks when no Spanish-labeled stream is returned. Availability and language identification depend on the upstream providers' audio metadata; this plugin does not force a dub.

## What Changed in v1.5.2

- **Synced Ranking with Addon v0.3.3:** Higher resolution first (`4K > 1080p > 720p > 480p`), then per-resolution priority order:
  - **4K (`>=2160p`):** **BeamCube** (incl. `M1`/`M2` mirrors) → **Punkflix** (even when Punkflix reports English Dual-Audio and BeamCube reports Original)
  - **1080p (`1080–2159p`):** **BeamCube** (incl. `M1`/`M2` mirrors) → **VidRock** → **Punkflix**
  - **Anime:** English/Original dubs ranked ahead of Japanese audio
- **Parallel 3-Provider Engine (`Promise.all`):** Queries **BeamCube 4K** (resolves TMDB→IMDb via `embed.beamcube.top/embed/...json` with no TMDB API key needed), **Punkflix 4K** (with `Referer`/`Origin: https://player.cinezo.live`), and **VidRock (`Astra` + `Lyra`)** simultaneously, capped at `MAX_RESULTS = 9` so single-digit prefixes (`1.`–`9.`) stay properly ordered under `NuvioMobile`'s UTF-16 sort.
- **Spanish-First Audio Preference:** Retains Spanish-labeled streams and ranks them ahead of other eligible languages; the original quality/provider ordering remains in effect when Spanish is unavailable.
- **Universal ES5 + Timerless QuickJS:** Zero `let`/`const`/`=>`/`async`/`await`/backticks and zero `setTimeout` dependency. Precomputed AES-256-CTR S-box & key schedule (5.6× faster on cold TV CPUs). Works on `NuvioMobile`, `NuvioTV`, `NuvioTVSmart` (LG webOS 5+/6+, Samsung Tizen 5.5 Node 4.4.3 / 6+), and `NuvioDesktop`.

## Intentionally Skipped / Disabled

- `Vidora Prism` (`atlantic.st` / `atlantic.bz` 502 timeouts & block slates) & `MovySX` (consistent upstream timeouts): disabled by default (`ENABLE_VIDORA=false`, `ENABLE_MOVYSX=false`).
- `VidRock Nova` (`planetaryodyssey.xyz`): `HTTP 403` without `Referer` + 64-byte PNG/WebP-wrapped segments.
- `VidGold`: verified 3-hop `d.whysosigmabro.cfd` → `HTTP 403`.
- `AnimeYubi`: fragile 3-hop chain (`3.8–4.3s` total).

## Local Test

```bash
node test.js
```

Measures HTTP `fetch()` call count + latency, checks ES5 & timerless QuickJS VM compatibility, asserts `NuvioMobile` UTF-16 sort order (`#1` at index 0), verifies zero `Nova` URLs and real `0x47` MPEG-TS `206` on `VidRock`, and tests Spanish-language priority and fallbacks.

## Attribution & Disclaimer

- Forked from `Boss17536/moviebox-nuvio-plugin` (MIT License).
- For educational and personal use only. Users are responsible for how they configure and use third-party sources in their jurisdiction.
