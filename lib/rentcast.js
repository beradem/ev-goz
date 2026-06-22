// RentCast /markets fetch + caching + key handling (PRD §8).
//
// SECURITY: this module runs ONLY in the background service worker. The API key
// is read from chrome.storage.local at call time, sent solely to
// api.rentcast.io over HTTPS in the X-Api-Key header, and is never returned to
// callers, written to the page/popup, included in the spreadsheet, or logged.
// Callers (popup) get back area market numbers only — never the key.
//
// Caching (PRD §8): in-memory for the session + chrome.storage.local for the
// day, keyed by zip, to conserve the RentCast free tier (~50 calls/month).

(function (root) {
  const API = "https://api.rentcast.io/v1/markets";
  const CACHE_KEY = "rentcast_market_cache";
  const QUOTA_KEY = "rentcast_quota_date"; // date we last hit the quota
  const mem = new Map(); // session cache: zip -> market

  function today() {
    const d = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${mm}-${dd}`;
  }

  function num(v) {
    const n = typeof v === "number" ? v : parseFloat(v);
    return isNaN(n) ? null : n;
  }

  // Reduce the RentCast payload to just what the benchmark + rent fallback need.
  function normalize(data) {
    if (!data) return null;
    const sale = data.saleData || {};
    const rental = data.rentalData || {};
    const areaPrice = num(sale.medianPrice) != null ? num(sale.medianPrice) : num(sale.averagePrice);
    const areaRent = num(rental.averageRent) != null ? num(rental.averageRent) : num(rental.medianRent);
    const rentByBeds = {};
    if (Array.isArray(rental.dataByBedrooms)) {
      for (const b of rental.dataByBedrooms) {
        const beds = num(b.bedrooms);
        const r = num(b.averageRent) != null ? num(b.averageRent) : num(b.medianRent);
        if (beds != null && r != null) rentByBeds[beds] = r;
      }
    }
    if (areaPrice == null && areaRent == null) return null;
    return { areaPrice, areaRent, rentByBeds };
  }

  async function getKey() {
    const o = await chrome.storage.local.get("rentcastApiKey");
    return (o.rentcastApiKey || "").trim();
  }

  async function readCache() {
    const o = await chrome.storage.local.get(CACHE_KEY);
    return o[CACHE_KEY] || {};
  }

  async function writeCache(cache) {
    await chrome.storage.local.set({ [CACHE_KEY]: cache });
  }

  // Returns { ok:true, market } or { ok:false, reason } where reason is one of:
  // bad-zip | no-key | quota | auth | no-data | network | parse | http-NNN.
  async function getMarket(zip) {
    zip = String(zip || "").trim();
    if (!/^\d{5}$/.test(zip)) return { ok: false, reason: "bad-zip" };

    if (mem.has(zip)) return { ok: true, market: mem.get(zip), cached: "mem" };

    const day = today();
    const cache = await readCache();
    const hit = cache[zip];
    if (hit && hit.date === day && hit.market) {
      mem.set(zip, hit.market);
      return { ok: true, market: hit.market, cached: "day" };
    }

    // If we already hit the quota today, don't spend more requests until
    // tomorrow (conserves the ~50/month free tier across runs).
    const quotaDate = (await chrome.storage.local.get(QUOTA_KEY))[QUOTA_KEY];
    if (quotaDate === day) return { ok: false, reason: "quota" };

    const key = await getKey();
    if (!key) return { ok: false, reason: "no-key" };

    let resp;
    try {
      resp = await fetch(`${API}?zipCode=${encodeURIComponent(zip)}`, {
        headers: { "X-Api-Key": key, Accept: "application/json" },
      });
    } catch (e) {
      return { ok: false, reason: "network" };
    }
    if (resp.status === 401 || resp.status === 403) return { ok: false, reason: "auth" };
    if (resp.status === 429) {
      await chrome.storage.local.set({ [QUOTA_KEY]: day });
      return { ok: false, reason: "quota" };
    }
    if (!resp.ok) return { ok: false, reason: "http-" + resp.status };

    let data;
    try {
      data = await resp.json();
    } catch (e) {
      return { ok: false, reason: "parse" };
    }
    const market = normalize(data);
    if (!market) return { ok: false, reason: "no-data" };

    mem.set(zip, market);
    cache[zip] = { date: day, market };
    await writeCache(cache);
    return { ok: true, market };
  }

  root.RentCast = { getMarket, normalize };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { getMarket, normalize };
  }
})(typeof self !== "undefined" ? self : globalThis);
