// Popup controller.
//
// One action: "Download spreadsheet" runs the pipeline (scrape -> auto-scroll ->
// RentCast benchmark -> calc) and writes the .xlsx. When "Include AI analysis"
// is checked and a Gemini key is set, it also asks the background agent for a
// best-buys writeup and adds it as an "AI Analysis" sheet.

const btn = document.getElementById("download");
const includeAi = document.getElementById("includeAi");
const statusEl = document.getElementById("status");

// type: "" (progress) | "ok" | "error" — drives the status color.
function setStatus(msg, type) {
  statusEl.textContent = msg;
  statusEl.className = "status" + (type ? " " + type : "");
}

// Merge stored assumptions over defaults; coerce to numbers.
async function loadAssumptions() {
  const defs = Assumptions.defaults();
  const stored = await chrome.storage.sync.get(Object.keys(defs));
  const merged = { ...defs };
  for (const k of Object.keys(defs)) {
    const v = stored[k];
    if (v != null && v !== "" && !isNaN(parseFloat(v))) merged[k] = parseFloat(v);
  }
  return merged;
}

// Scrape the active tab and run the full analysis. Returns
// { site, analyzed, assumptions, note } or { error }.
async function analyzeActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return { error: "No active tab." };

  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: [
      "content/adapters/zillow.js",
      "content/adapters/redfin.js",
      "content/adapters/realtor.js",
      "content/adapters/shorewest.js",
      "content/adapters/fsbo.js",
      "content/index.js",
    ],
  });

  setStatus("Loading all results…");
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => window.__realEstateScreener.autoScroll(),
  });

  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => window.__realEstateScreener.scrape(),
  });
  const payload = results && results[0] && results[0].result;
  if (!payload) return { error: "Could not read the page." };
  if (payload.error) return { error: payload.error };

  const listings = payload.listings || [];
  if (!listings.length) return { error: "No listings found on this page." };

  const a = await loadAssumptions();

  // Area benchmark: one RentCast call per unique zip (cached in the worker).
  const zips = [...new Set(listings.map((l) => l.zip).filter((z) => /^\d{5}$/.test(z)))];
  setStatus(`Found ${listings.length} listings — fetching area data…`);
  const benchmarks = {};
  let noKey = false;
  let quota = false;
  const errors = new Set();
  for (const zip of zips) {
    if (quota) break;
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: "rentcastMarket", zip });
    } catch (e) {
      res = { ok: false, reason: "error" };
    }
    if (res && res.ok) {
      benchmarks[zip] = {
        market: res.market,
        areaCapRate: Calc.areaCapRate(res.market.areaPrice, res.market.areaRent, a),
      };
    } else if (res && res.reason === "no-key") {
      noKey = true;
    } else if (res && res.reason === "quota") {
      quota = true;
    } else if (res && res.reason && res.reason !== "no-data" && res.reason !== "bad-zip") {
      errors.add(res.reason);
    }
  }

  // Analyze one raw listing against the benchmarks/assumptions in scope.
  function analyzeOne(l) {
    const b = benchmarks[l.zip];
    const market = b ? b.market : null;
    const areaCap = b ? b.areaCapRate : null;
    let areaRent = null;
    if (market) {
      areaRent =
        l.beds != null && market.rentByBeds[l.beds] != null
          ? market.rentByBeds[l.beds]
          : market.areaRent;
    }
    const m = Calc.analyze(l, a, areaRent);
    return {
      address: l.address,
      zip: l.zip,
      url: l.url || "",
      ...m,
      areaCapRate: areaCap,
      recommendation: Calc.classify(m), // positive / negative / INSUFFICIENT DATA
    };
  }

  setStatus(`Analyzing ${listings.length} listings…`);
  const analyzed = listings.map(analyzeOne);

  // Detail-page enrichment (Zillow only): real HOA + tax + rent for the top
  // picks, which the search payload omits. Capped to limit requests/anti-bot.
  if (payload.site === "zillow") {
    const targets = analyzed
      .map((row, i) => ({ row, i }))
      .filter((x) => x.row.url && x.row.recommendation === "positive")
      .sort((p, q) => (q.row.capRate || 0) - (p.row.capRate || 0))
      .slice(0, 15);
    if (targets.length) {
      setStatus(`Fetching full details for ${targets.length} top picks…`);
      let details = [];
      try {
        details = await chrome.runtime.sendMessage({
          type: "fetchDetails",
          items: targets.map((t) => ({ url: t.row.url, price: listings[t.i].price })),
        });
      } catch (e) {
        details = [];
      }
      const byUrl = {};
      for (const d of details || []) if (d && d.url) byUrl[d.url] = d;
      for (const t of targets) {
        const d = byUrl[t.row.url];
        if (!d) continue;
        const raw = listings[t.i];
        if (d.hoaMonthly != null) raw.hoaMonthly = d.hoaMonthly;
        if (d.taxAnnual != null) raw.taxAnnual = d.taxAnnual;
        if (d.rentEstimate != null && !(raw.rentEstimate > 0)) raw.rentEstimate = d.rentEstimate;
        analyzed[t.i] = analyzeOne(raw); // recompute with enriched inputs
      }
    }
  }

  let note = "";
  if (noKey) note = " (no RentCast key — set one in Settings; benchmark skipped)";
  else if (quota) note = " (RentCast quota hit — some benchmarks skipped)";
  else if (errors.size) {
    const r = [...errors][0];
    const msg =
      r === "auth"
        ? "RentCast rejected the key — check the key / that your plan is active"
        : r === "network"
        ? "couldn't reach RentCast (network)"
        : /^http-/.test(r)
        ? `RentCast error ${r.replace("http-", "")}`
        : `RentCast issue: ${r}`;
    note = ` (${msg})`;
  }

  return { site: payload.site, analyzed, assumptions: a, note };
}

btn.addEventListener("click", async () => {
  btn.disabled = true;
  setStatus("Scanning page…");
  try {
    const r = await analyzeActiveTab();
    if (r.error) {
      setStatus(r.error, "error");
      return;
    }

    let ai = null;
    let aiNote = "";
    if (includeAi.checked) {
      setStatus(`Generating AI analysis for ${r.analyzed.length} listings… (10–30s)`);
      try {
        ai = await chrome.runtime.sendMessage({
          type: "analyzeListings",
          listings: r.analyzed,
          assumptions: r.assumptions,
          site: r.site,
        });
      } catch (e) {
        ai = { ok: false, message: String(e) };
      }
      if (!ai || !ai.ok) {
        aiNote = ` (AI analysis skipped: ${(ai && (ai.message || ai.reason)) || "unknown error"})`;
        ai = null;
      } else {
        aiNote = " + AI analysis";
        markBestPicks(r.analyzed, ai.bestAddresses);
      }
    }

    downloadListingsXlsx(r.site, r.analyzed, r.assumptions, ai);
    const ok = !r.note && !aiNote.startsWith(" (AI");
    setStatus(`Done — exported ${r.analyzed.length} listings${aiNote}.${r.note}`, ok ? "ok" : "");
  } catch (e) {
    setStatus("Error: " + (e && e.message ? e.message : String(e)), "error");
  } finally {
    btn.disabled = false;
  }
});

// Upgrade the AI's chosen best buys to "best possible" (tolerant address match).
function markBestPicks(rows, bestAddresses) {
  if (!Array.isArray(bestAddresses) || !bestAddresses.length) return;
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const best = bestAddresses.map(norm).filter(Boolean);
  for (const row of rows) {
    const ra = norm(row.address);
    if (ra && best.some((b) => ra.includes(b) || b.includes(ra))) {
      row.recommendation = "best possible";
    }
  }
}

document.getElementById("settings").addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});
