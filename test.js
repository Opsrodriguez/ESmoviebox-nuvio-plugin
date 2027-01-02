// Live test harness for MovieBox Fast v1.3.0 unified Nuvio plugin.
// Counts exact HTTP fetch() calls + serial-sum latency (worst-case mobile bridge),
// verifies NuvioMobile UTF-16 sort keeps #1 at index 0, verifies VidRock 0x47 MPEG-TS 206,
// tests strict timerless NuvioTV QuickJS mode, and unit-tests Steps 2 & 3 fallbacks.
// Run: node test.js

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));
if (!Array.isArray(manifest.scrapers) || manifest.scrapers.length !== 1) {
  throw new Error(`Expected exactly 1 unified scraper, got ${manifest.scrapers && manifest.scrapers.length}`);
}
const scraper = manifest.scrapers[0];
const code = fs.readFileSync(path.join(__dirname, scraper.filename), "utf8");

function makeSpyFetch(impl) {
  const calls = [];
  const fn = async (url, opts) => {
    const t0 = performance.now();
    try {
      const res = await impl(url, opts);
      calls.push({ url: String(url), status: res.status, ms: Math.round(performance.now() - t0) });
      return res;
    } catch (e) {
      calls.push({ url: String(url), status: "ERR", ms: Math.round(performance.now() - t0) });
      throw e;
    }
  };
  return { fn, calls };
}

function loadInStrictSandbox(withTimers, fetchFn) {
  const mod = { exports: {} };
  const globals = {
    module: mod,
    exports: mod.exports,
    fetch: fetchFn,
    console: globalThis.console,
    Promise, RegExp, Array, Object, String, Number, Math, JSON, Error, Date,
    encodeURIComponent, parseInt, parseFloat, isNaN
  };
  if (withTimers) {
    globals.setTimeout = globalThis.setTimeout;
    globals.clearTimeout = globalThis.clearTimeout;
  }
  const ctx = vm.createContext(globals);
  vm.runInContext(code, ctx, { filename: scraper.filename });
  return mod.exports;
}

// Mirror NuvioMobile StreamFetchSupport.kt:142-149 exact UTF-16 lexicographical sort
function nuvioMobileSort(streams) {
  return [...streams].sort((a, b) => {
    const sa = String(a.provider || "").toLowerCase();
    const sb = String(b.provider || "").toLowerCase();
    if (sa !== sb) return sa < sb ? -1 : 1;
    const la = String(a.name || a.title || "Stream").toLowerCase();
    const lb = String(b.name || b.title || "Stream").toLowerCase();
    if (la !== lb) return la < lb ? -1 : 1;
    const da = `${a.quality || ""} • ${a.size || ""} • ${a.language || ""}`.toLowerCase();
    const db = `${b.quality || ""} • ${b.size || ""} • ${b.language || ""}`.toLowerCase();
    return da < db ? -1 : da > db ? 1 : 0;
  });
}

function assertMobileSortTop(streams, label) {
  const sorted = nuvioMobileSort(streams);
  for (let i = 0; i < streams.length; i++) {
    if (sorted[i].url !== streams[i].url) {
      throw new Error(`${label} UTF-16 sort reordered index ${i}: got "${sorted[i].name}" instead of "${streams[i].name}"`);
    }
  }
  if (!/^1\.\s/.test(sorted[0].name)) {
    throw new Error(`${label} #1 missing "1. " prefix: "${sorted[0].name}"`);
  }
}

async function verifyVidrockTs(url, label) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${label} playlist HTTP ${r.status}`);
  const pl = await r.text();
  if (!pl.trimStart().startsWith("#EXTM3U")) throw new Error(`${label} missing #EXTM3U`);
  let mediaUrl = url;
  let mediaText = pl;
  if (pl.includes("#EXT-X-STREAM-INF")) {
    const uri = pl.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith("#"));
    mediaUrl = new URL(uri, url).toString();
    const vr = await fetch(mediaUrl);
    if (!vr.ok) throw new Error(`${label} variant HTTP ${vr.status}`);
    mediaText = await vr.text();
  }
  const seg = mediaText.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith("#"));
  const segUrl = new URL(seg, mediaUrl).toString();
  const sr = await fetch(segUrl, { headers: { Range: "bytes=0-65535" } });
  const buf = Buffer.from(await sr.arrayBuffer());
  const isTs = sr.status === 206 && buf.length > 376 && buf[0] === 0x47 && buf[188] === 0x47 && buf[376] === 0x47;
  if (!isTs) throw new Error(`${label} failed 0x47 TS check (status=${sr.status}, len=${buf.length})`);
  return `TS_OK(206, ${sr.headers.get("content-type")}, ${buf.length}B)`;
}

const TITLES = [
  { label: "Inception (movie)", tmdbId: "27205", type: "movie", season: null, episode: null },
  { label: "Interstellar (movie)", tmdbId: "157336", type: "movie", season: null, episode: null },
  { label: "Loki S01E04 (tv)", tmdbId: "84958", type: "tv", season: 1, episode: 4 },
  { label: "From S01E01 (tv)", tmdbId: "124364", type: "tv", season: 1, episode: 1 },
  { label: "Attack on Titan S01E01 (anime)", tmdbId: "1429", type: "tv", season: 1, episode: 1 },
  { label: "Demon Slayer S01E01 (anime)", tmdbId: "85937", type: "tv", season: 1, episode: 1 },
  { label: "Jujutsu Kaisen S01E01 (anime)", tmdbId: "95479", type: "tv", season: 1, episode: 1 }
];

function mockJson(obj, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(obj), json: async () => obj };
}

(async () => {
  console.log(`Loaded: ${manifest.name} v${manifest.version} | ${manifest.scrapers.length} unified scraper (${scraper.filename}, ${(code.length / 1024).toFixed(1)} KB)\n`);
  let failures = 0;
  let checkedTs = 0;

  // Mode 1: Live waterfall across all 7 titles with HTTP call count & serial-sum ms
  console.log("--- MODE 1: Live 2-Hop Waterfall (normal timers + UTF-16 sort + 0x47 TS check) ---");
  for (const t of TITLES) {
    const spy = makeSpyFetch(globalThis.fetch);
    const plugin = loadInStrictSandbox(true, spy.fn);
    const t0 = performance.now();
    const streams = await plugin.getStreams(t.tmdbId, t.type, t.season, t.episode);
    const wallMs = Math.round(performance.now() - t0);
    const serialMs = spy.calls.reduce((acc, c) => acc + c.ms, 0);
    console.log(`\n=== ${t.label} => ${streams.length} streams | calls=${spy.calls.length} | wall=${wallMs}ms | serialSum=${serialMs}ms ===`);
    if (!streams.length) { failures++; console.error("  FAIL: 0 streams"); continue; }
    assertMobileSortTop(streams, t.label);
    for (const s of streams) {
      if (/planetaryodyssey\.xyz/i.test(s.url) || /\bNova\b/i.test(s.title)) {
        throw new Error(`Nova URL leaked: ${s.title}`);
      }
      console.log(`  ${s.name} | desc: ${s.size} • ${s.language} | ${s.title}`);
    }
    for (const c of spy.calls) {
      console.log(`    [http] ${c.status} ${c.ms}ms ${c.url.slice(0, 80)}`);
    }
    for (const vs of streams.filter(s => /VidRock (Astra|Lyra)/.test(s.title))) {
      const tsRes = await verifyVidrockTs(vs.url, `${t.label} ${vs.title}`);
      checkedTs++;
      console.log(`    [verify ${vs.title.includes("Astra") ? "Astra" : "Lyra"}] ${tsRes}`);
    }
  }

  // Mode 2: Strict timerless NuvioTV QuickJS VM
  console.log("\n--- MODE 2: Strict NuvioTV QuickJS VM (NO setTimeout/clearTimeout) ---");
  for (const t of [TITLES[0], TITLES[2], TITLES[4]]) {
    const spy = makeSpyFetch(globalThis.fetch);
    const plugin = loadInStrictSandbox(false, spy.fn);
    const t0 = performance.now();
    const streams = await plugin.getStreams(t.tmdbId, t.type, t.season, t.episode);
    const wallMs = Math.round(performance.now() - t0);
    const serialMs = spy.calls.reduce((acc, c) => acc + c.ms, 0);
    assertMobileSortTop(streams, `[no-timers] ${t.label}`);
    console.log(`=== [no-timers] ${t.label} => ${streams.length} streams | calls=${spy.calls.length} | wall=${wallMs}ms | serialSum=${serialMs}ms | #1: ${streams[0].name} ===`);
  }

  // Mode 3: Dead fallbacks disabled (Vidora & MovySX skipped when BC/PF/VR miss -> 3 HTTP calls max)
  console.log("\n--- MODE 3: Dead Fallbacks Disabled Unit Test ---");
  {
    const spy3 = makeSpyFetch(async (url) => {
      if (url.includes("vidrock.net") || url.includes("beamcube.top") || url.includes("punkflix.net")) return mockJson({});
      throw new Error("unexpected dead fallback call: " + url);
    });
    const p3 = loadInStrictSandbox(true, spy3.fn);
    const s3 = await p3.getStreams("99999", "movie", null, null);
    if (spy3.calls.length !== 3 || s3.length !== 0) {
      throw new Error(`Dead fallback guard failed: calls=${spy3.calls.length}, len=${s3.length}`);
    }
    console.log(`  PASS Mode 3 (dead Vidora/MovySX skipped): calls=${spy3.calls.length}, streams=0`);
  }

  // Mode 4: Non-English keyword audio guard + resolution-first sort (zero extra HTTP calls, ES5 token-safe)
  console.log("\n--- MODE 4: Non-English Keyword Guard & Resolution-First Unit Test ---");
  {
    const mockMaster = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080\nhttps://cdn.example.com/1080.m3u8\n";
    const spy4 = makeSpyFetch(async (url) => {
      if (url.includes("vidrock.net/api/")) {
        return mockJson({
          Astra: { url: "https://cdn.example.com/master.m3u8", language: "English" },
          Lyra: { url: "https://cdn.example.com/lyra_hi.m3u8", language: "Hindi" }
        });
      }
      if (url.includes("beamcube.top/embed/")) {
        return mockJson({ available: true, imdb: "tt0012345" });
      }
      if (url.includes("beamcube.top/api/play")) {
        return mockJson({
          sources: [{ file: "https://v.corkfalcon.top/v/abc/master.m3u8", type: "hls", height: 2160, also: ["https://v.lumenpod.top"] }]
        });
      }
      if (url.includes("punkflix.net/movie/")) {
        return mockJson({
          quality: { resolution: "3840x1600", video_codec: "h264" },
          stream: { hls: "https://media.punkflix.net/s/abc/index.m3u8" },
          audio: [{ language: "hin", default: true }, { language: "eng", default: false }, { language: "spa", default: false }]
        });
      }
      if (url.includes("master.m3u8")) {
        return { ok: true, status: 200, text: async () => mockMaster, json: async () => ({}) };
      }
      throw new Error("unexpected url: " + url);
    });
    const p4 = loadInStrictSandbox(true, spy4.fn);
    const out4 = await p4.getStreams("12345", "movie", null, null);
    assertMobileSortTop(out4, "Mode4-EnglishGuard");
    if (spy4.calls.length !== 5) {
      throw new Error(`Unexpected HTTP call count! expected=5 got=${spy4.calls.length}`);
    }
    if (out4.length !== 4 || out4[0].title.indexOf("Punkflix Dual") === -1 || out4[0].language !== "Spanish Dual" || out4[1].title.indexOf("BeamCube") === -1 || out4[2].title.indexOf("BeamCube M1") === -1 || out4[3].title.indexOf("VidRock Astra") === -1) {
      throw new Error(`Expected Spanish Punkflix Dual first, then 4K BC > BC M1 > 1080p VR Astra, got: ${JSON.stringify(out4)}`);
    }

    // Verify v0.3.3 parity: 4K BC/M1/M2 > PF Dual; 1080p BC/M1 > VR > PF Dual; English/Original before Japanese
    const parity = p4.formatStreams([
      { source: "Punkflix Dual", url: "https://cdn.example.com/pf4k.m3u8", fmt: "HLS", isMp4: false, height: 2160, lang: "English", speedTag: "HLS • 10ms", headers: {} },
      { source: "BeamCube M2", url: "https://cdn.example.com/bcm2_4k.m3u8", fmt: "HLS", isMp4: false, height: 2160, lang: "Original", speedTag: "HLS • 10ms", headers: {} },
      { source: "BeamCube M1", url: "https://cdn.example.com/bcm1_4k.m3u8", fmt: "HLS", isMp4: false, height: 2160, lang: "Original", speedTag: "HLS • 10ms", headers: {} },
      { source: "BeamCube", url: "https://cdn.example.com/bc4k.m3u8", fmt: "HLS", isMp4: false, height: 2160, lang: "Original", speedTag: "HLS • 10ms", headers: {} },
      { source: "Punkflix Dual", url: "https://cdn.example.com/pf1080.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "English", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/vr1080.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "English", speedTag: "HLS • 10ms", headers: {} },
      { source: "BeamCube M1", url: "https://cdn.example.com/bcm1_1080.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Original", speedTag: "HLS • 10ms", headers: {} },
      { source: "BeamCube", url: "https://cdn.example.com/bc1080.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Original", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/ja4k.m3u8", fmt: "HLS", isMp4: false, height: 2160, lang: "Japanese", speedTag: "HLS • 10ms", headers: {} }
    ]);
    assertMobileSortTop(parity, "Mode4-v033Parity");
    const expectedOrder = [
      "https://cdn.example.com/bc4k.m3u8",
      "https://cdn.example.com/bcm1_4k.m3u8",
      "https://cdn.example.com/bcm2_4k.m3u8",
      "https://cdn.example.com/pf4k.m3u8",
      "https://cdn.example.com/bc1080.m3u8",
      "https://cdn.example.com/bcm1_1080.m3u8",
      "https://cdn.example.com/vr1080.m3u8",
      "https://cdn.example.com/pf1080.m3u8",
      "https://cdn.example.com/ja4k.m3u8"
    ];
    for (let pi = 0; pi < expectedOrder.length; pi++) {
      if (parity[pi].url !== expectedOrder[pi]) {
        throw new Error(`v0.3.3 parity mismatch at index ${pi}: expected ${expectedOrder[pi]}, got ${parity[pi].url}`);
      }
    }

    // Spanish variants lead; existing quality order and non-Spanish fallbacks remain.
    const direct = p4.formatStreams([
      { source: "VidRock Astra", url: "https://cdn.example.com/hi.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Hindi", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/ta.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Tamil", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/fr.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "French", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/de.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "German", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/en720.m3u8", fmt: "HLS", isMp4: false, height: 720, lang: "English", filename: "The.Shining.Space.720p.m3u8", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/unk1080.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Unknown", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/dual2160.m3u8", fmt: "HLS", isMp4: false, height: 2160, lang: "English", filename: "Movie.Hindi.English.2160p.m3u8", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/castellano1080.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Castellano", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/espanol720.m3u8", fmt: "HLS", isMp4: false, height: 720, lang: "Español latino", speedTag: "HLS • 10ms", headers: {} }
    ]);
    assertMobileSortTop(direct, "Mode4-Direct");
    if (direct.length !== 5 || direct[0].url !== "https://cdn.example.com/castellano1080.m3u8" || direct[1].url !== "https://cdn.example.com/espanol720.m3u8" || direct[2].url !== "https://cdn.example.com/dual2160.m3u8" || direct[3].url !== "https://cdn.example.com/unk1080.m3u8" || direct[4].url !== "https://cdn.example.com/en720.m3u8") {
      throw new Error(`Direct keyword/resolution guard failed: ${JSON.stringify(direct)}`);
    }
    const allBanned = p4.formatStreams([
      { source: "VidRock Astra", url: "https://cdn.example.com/hi3.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Hindi Dubbed", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/fr3.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "French Dub", speedTag: "HLS • 10ms", headers: {} }
    ]);
    if (allBanned.length !== 0) {
      throw new Error(`Expected empty on all-banned, got ${allBanned.length}`);
    }
    console.log(`  PASS Mode 4 (Spanish-first + fallback order): HTTP calls=${spy4.calls.length}, Spanish variants first, existing non-Spanish filters and ranking preserved`);
  }

  console.log(`\nSummary: failures=${failures}, vidrock_ts_verified=${checkedTs}`);
  if (failures > 0 || checkedTs === 0) process.exit(1);
})();
