// Zillow detail-page enrichment (runs in the background service worker).
//
// HOA fees and property tax are NOT in Zillow's search-results payload — only on
// each listing's detail page. This fetches a listing's detail HTML and pulls the
// real monthly HOA, annual tax, and Rent Zestimate from the embedded JSON via
// regex (no DOM in a worker; regex is also resilient to structure churn).
//
// Best-effort: anti-bot pages / missing fields just yield nulls, and the caller
// keeps its fallbacks. Used only for the top picks to limit request volume.

(function (root) {
  function num(html, re) {
    const m = html.match(re);
    if (!m) return null;
    const v = parseFloat(String(m[1]).replace(/,/g, ""));
    return isNaN(v) ? null : v;
  }

  // Parse HOA (monthly) / tax (annual) / rent (monthly) out of detail-page HTML.
  // `price` lets us derive tax from propertyTaxRate when no dollar amount given.
  function parseDetail(html, price) {
    let hoa = num(html, /"monthlyHoaFee"\s*:\s*"?([\d.,]+)"?/);
    if (hoa == null) {
      const m = html.match(/"hoaFee"\s*:\s*"?\$?([\d.,]+)"?\s*([A-Za-z\/ ]+)?/);
      if (m) {
        let v = parseFloat(m[1].replace(/,/g, ""));
        if (!isNaN(v)) {
          if (m[2] && /annual|year|yr/i.test(m[2])) v /= 12;
          hoa = v;
        }
      }
    }

    let tax = num(html, /"taxAnnualAmount"\s*:\s*"?([\d.,]+)"?/);
    if (tax == null) {
      const rate = num(html, /"propertyTaxRate"\s*:\s*([\d.]+)/);
      if (rate != null && price > 0) tax = (price * rate) / 100;
    }

    const rent = num(html, /"rentZestimate"\s*:\s*([\d.]+)/);

    return {
      hoaMonthly: hoa != null ? Math.round(hoa) : null,
      taxAnnual: tax != null ? Math.round(tax) : null,
      rentEstimate: rent != null ? Math.round(rent) : null,
    };
  }

  async function fetchDetail(url, price) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    let resp;
    try {
      resp = await fetch(url, { credentials: "include", signal: ctrl.signal });
    } catch (e) {
      clearTimeout(timer);
      return { ok: false };
    }
    clearTimeout(timer);
    if (!resp.ok) return { ok: false };
    let html = "";
    try {
      html = await resp.text();
    } catch (e) {
      return { ok: false };
    }
    return { ok: true, ...parseDetail(html, price) };
  }

  // Fetch many with limited concurrency. items: [{ url, price }].
  async function fetchDetails(items, concurrency = 4) {
    const out = new Array(items.length);
    let next = 0;
    async function worker() {
      while (next < items.length) {
        const idx = next++;
        const it = items[idx];
        const r = await fetchDetail(it.url, it.price);
        out[idx] = { url: it.url, ...(r.ok ? r : {}) };
      }
    }
    const n = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: n }, worker));
    return out;
  }

  root.ZDetail = { fetchDetails, parseDetail };
  if (typeof module !== "undefined" && module.exports) module.exports = { fetchDetails, parseDetail };
})(typeof self !== "undefined" ? self : globalThis);
