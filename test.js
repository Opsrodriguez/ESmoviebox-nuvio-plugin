// Live test harness for MovieBox Fast v1.4.1 unified Nuvio plugin.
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

  // Mode 3: Unit-test Step 2 (Vidora MP4 fallback, 2 calls total) & Step 3 (MovySX miami->seattle fallback)
  console.log("\n--- MODE 3: Fallback Path Unit Tests (Step 2 Vidora + Step 3 MovySX) ---");
  {
    const spy2 = makeSpyFetch(async (url) => {
      if (url.includes("vidrock.net")) return mockJson({});
      if (url.includes("stream.hls.lol/mbox")) {
        return mockJson({
          tracks: [
            { kind: "mp4", quality: "1080p", lang: "English", url: "https://cdn.example.com/v1080.mp4" },
            { kind: "mp4", quality: "720p", lang: "English", url: "https://cdn.example.com/v720.mp4" }
          ]
        });
      }
      throw new Error("unexpected url: " + url);
    });
    const p2 = loadInStrictSandbox(true, spy2.fn);
    const s2 = await p2.getStreams("99999", "movie", null, null);
    assertMobileSortTop(s2, "Step2-Vidora");
    if (spy2.calls.length !== 2 || s2.length !== 2 || s2[0].type !== "mp4") {
      throw new Error(`Step 2 failed: calls=${spy2.calls.length}, len=${s2.length}`);
    }
    console.log(`  PASS Step 2 (Vidora Prism MP4): calls=${spy2.calls.length}, #1="${s2[0].name}" (${s2[0].size})`);
  }
  {
    const spy3 = makeSpyFetch(async (url) => {
      if (url.includes("vidrock.net")) return mockJson({});
      if (url.includes("stream.hls.lol/mbox")) return mockJson({ error: "no_source" });
      if (url.includes("/seed?")) return mockJson({ seed: "abc123" });
      if (url.includes("/miami/sources")) return { ok: false, status: 500, text: async () => "" };
      if (url.includes("/seattle/sources")) return { ok: false, status: 404, text: async () => "" };
      throw new Error("unexpected url: " + url);
    });
    const p3 = loadInStrictSandbox(true, spy3.fn);
    const s3 = await p3.getStreams("99999", "movie", null, null);
    // Exact waterfall budget: 1 (VidRock) + 1 (Vidora) + 1 (seed) + 1 (miami) + 1 (seattle) = 5 calls max on total miss!
    if (spy3.calls.length !== 5 || s3.length !== 0) {
      throw new Error(`Step 3 miss budget failed: calls=${spy3.calls.length}, len=${s3.length}`);
    }
    console.log(`  PASS Step 3 total-miss budget (miami->seattle): calls=${spy3.calls.length} (no 6-shard storm!)`);
  }

  // Mode 4: Strict English-only audio guard (zero extra HTTP calls, ES5 token-safe)
  console.log("\n--- MODE 4: English-Only Audio Guard Unit & Call-Count Test ---");
  {
    const mockMaster = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080\nhttps://cdn.example.com/1080.m3u8\n";
    const spy4 = makeSpyFetch(async (url) => {
      if (url.includes("vidrock.net/api/")) {
        return mockJson({
          Astra: { url: "https://cdn.example.com/master.m3u8", language: "English" },
          Lyra: { url: "https://cdn.example.com/lyra_hi.m3u8", language: "Hindi" }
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
    if (spy4.calls.length !== 2) {
      throw new Error(`English guard added HTTP calls! expected=2 got=${spy4.calls.length}`);
    }
    if (out4.length !== 1 || out4[0].language !== "English") {
      throw new Error(`Expected only English stream, got: ${JSON.stringify(out4)}`);
    }

    // Direct formatStreams assertions: Hindi, Japanese, Hindi+English dropped; word-boundary safe; unknown fallback
    const direct = p4.formatStreams([
      { source: "VidRock Astra", url: "https://cdn.example.com/hi.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Hindi", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/ja.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Japanese", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/dual.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "English", filename: "Movie.Hindi.English.m3u8", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/unk.m3u8", fmt: "HLS", isMp4: false, height: 720, lang: "Unknown", speedTag: "HLS • 10ms", headers: {} },
      { source: "VidRock Astra", url: "https://cdn.example.com/en.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "English", filename: "The.Shining.Space.1080p.m3u8", speedTag: "HLS • 10ms", headers: {} }
    ]);
    assertMobileSortTop(direct, "Mode4-Direct");
    if (direct.length !== 1 || direct[0].url !== "https://cdn.example.com/en.m3u8") {
      throw new Error(`Direct English guard failed: ${JSON.stringify(direct)}`);
    }
    const unkOnly = p4.formatStreams([
      { source: "Vidora", url: "https://cdn.example.com/hi2.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Hindi", speedTag: "HLS • 10ms", headers: {} },
      { source: "Vidora", url: "https://cdn.example.com/u2.m3u8", fmt: "HLS", isMp4: false, height: 720, lang: "Unknown", speedTag: "HLS • 10ms", headers: {} }
    ]);
    if (unkOnly.length !== 1 || unkOnly[0].url !== "https://cdn.example.com/u2.m3u8") {
      throw new Error(`Unknown fallback failed: ${JSON.stringify(unkOnly)}`);
    }
    const allBanned = p4.formatStreams([
      { source: "Vidora", url: "https://cdn.example.com/hi3.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "Hindi Dubbed", speedTag: "HLS • 10ms", headers: {} },
      { source: "Vidora", url: "https://cdn.example.com/ja3.m3u8", fmt: "HLS", isMp4: false, height: 1080, lang: "jap", speedTag: "HLS • 10ms", headers: {} }
    ]);
    if (allBanned.length !== 0) {
      throw new Error(`Expected empty on all-banned, got ${allBanned.length}`);
    }
    console.log(`  PASS Mode 4 (English-only guard): HTTP calls=${spy4.calls.length} (unchanged), Hindi/Japanese/dual dropped, "The Shining Space" kept, unknown fallback OK`);
  }

  console.log(`\nSummary: failures=${failures}, vidrock_ts_verified=${checkedTs}`);
  if (failures > 0 || checkedTs === 0) process.exit(1);
})();
