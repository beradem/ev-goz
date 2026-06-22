// Zillow adapter.
//
// Exports parseListings() -> normalized listing array (see PRD §4 "Adapter
// contract"). Registers itself on window.__screenerAdapters keyed by the
// hostname suffix it handles, so content/index.js can pick it by host.
//
// Strategy: the VISIBLE CARDS in the DOM are the source of truth for which
// listings are exported. Zillow is a single-page app — the embedded JSON data
// block is written once at server-side page load and is NOT updated when the
// user changes their search in-page, so trusting it leads to exporting stale
// results. We therefore read the current cards and use the JSON block only to
// *enrich* matching cards (by zpid) with beds / sqft / Rent Zestimate. If no
// cards are readable at all, we fall back to the JSON block.

(() => {
  window.__screenerAdapters = window.__screenerAdapters || {};

  // "$1,234,000" / "$1.2M" / "$950K" -> 1234000 / 1200000 / 950000
  function parsePrice(text) {
    if (text == null) return null;
    if (typeof text === "number") return Math.round(text);
    const t = String(text).replace(/[,\s]/g, "").toUpperCase();
    const m = t.match(/\$?([\d.]+)\s*([KM])?/);
    if (!m) return null;
    let n = parseFloat(m[1]);
    if (isNaN(n)) return null;
    if (m[2] === "K") n *= 1e3;
    else if (m[2] === "M") n *= 1e6;
    return Math.round(n);
  }

  // Pull the trailing 5-digit ZIP out of a full address string.
  function extractZip(addr) {
    if (!addr) return "";
    const matches = String(addr).match(/\b\d{5}\b/g);
    return matches ? matches[matches.length - 1] : "";
  }

  function emptyListing() {
    return {
      address: "", zip: "", price: null, taxAnnual: null, hoaMonthly: null,
      beds: null, sqft: null, rentEstimate: null, url: "",
    };
  }

  // ---- JSON data island (enrichment + fallback) ----------------------------

  // Walk a parsed object graph and return the largest array whose elements
  // look like Zillow listings. Robust to Zillow moving the data around.
  function collectListResults(root) {
    let best = [];
    const seen = new Set();
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (seen.has(node)) continue;
      seen.add(node);
      if (Array.isArray(node)) {
        const looksLikeListings =
          node.length > 0 &&
          node.every(
            (it) =>
              it &&
              typeof it === "object" &&
              ("zpid" in it ||
                "unformattedPrice" in it ||
                ("address" in it && "price" in it))
          );
        if (looksLikeListings && node.length > best.length) best = node;
        for (const it of node) stack.push(it);
      } else {
        for (const k of Object.keys(node)) stack.push(node[k]);
      }
    }
    return best;
  }

  function normalizeJsonItem(it) {
    const info = (it.hdpData && it.hdpData.homeInfo) || {};
    const address =
      it.address ||
      [it.addressStreet, it.addressCity, it.addressState, it.addressZipcode]
        .filter(Boolean)
        .join(", ");
    const zip = it.addressZipcode || info.zipcode || extractZip(address);
    const priceRaw =
      it.unformattedPrice != null
        ? it.unformattedPrice
        : info.price != null
        ? info.price
        : it.price;
    const zpid = it.zpid != null ? String(it.zpid) : info.zpid != null ? String(info.zpid) : null;
    return {
      zpid,
      address: String(address || "").trim(),
      zip: String(zip || ""),
      price: parsePrice(priceRaw),
      taxAnnual: null,
      // HOA usually lives on the detail page, not the search payload — but pull
      // it if Zillow happens to include a monthly HOA field here.
      hoaMonthly:
        info.monthlyHoaFee != null
          ? parsePrice(info.monthlyHoaFee)
          : info.hoaFee != null
          ? parsePrice(info.hoaFee)
          : it.monthlyHoaFee != null
          ? parsePrice(it.monthlyHoaFee)
          : null,
      beds: it.beds != null ? it.beds : info.bedrooms != null ? info.bedrooms : null,
      sqft: it.area != null ? it.area : info.livingArea != null ? info.livingArea : null,
      // Zillow has moved this field around; check the known spots.
      rentEstimate:
        info.rentZestimate != null
          ? info.rentZestimate
          : it.rentZestimate != null
          ? it.rentZestimate
          : info.rentZestimateLabel != null
          ? parsePrice(info.rentZestimateLabel)
          : null,
      url: it.detailUrl
        ? new URL(it.detailUrl, location.origin).href
        : zpid
        ? `https://www.zillow.com/homedetails/${zpid}_zpid/`
        : "",
    };
  }

  function jsonListings() {
    const scripts = Array.from(document.querySelectorAll("script"));
    let best = [];
    for (const s of scripts) {
      const raw = s.textContent || "";
      if (!raw.includes("listResults") && !raw.includes('"zpid"')) continue;
      const text = raw.trim().replace(/^<!--/, "").replace(/-->$/, "");
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (e) {
        continue;
      }
      const arr = collectListResults(parsed);
      if (arr.length > best.length) best = arr;
    }
    return best.map(normalizeJsonItem);
  }

  // Normalize an address for matching: expand common street-type / direction
  // words so "6540 W Mill ROAD #6542" and "6540 W Mill Rd #6542" collide.
  function normAddr(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/\broad\b/g, "rd")
      .replace(/\bstreet\b/g, "st")
      .replace(/\bavenue\b/g, "ave")
      .replace(/\bdrive\b/g, "dr")
      .replace(/\blane\b/g, "ln")
      .replace(/\bcourt\b/g, "ct")
      .replace(/\bboulevard\b/g, "blvd")
      .replace(/\bplace\b/g, "pl")
      .replace(/\bcircle\b/g, "cir")
      .replace(/\bterrace\b/g, "ter")
      .replace(/\bparkway\b/g, "pkwy")
      .replace(/\bhighway\b/g, "hwy")
      .replace(/[^a-z0-9]/g, "");
  }

  // Index the JSON listings by zpid AND by normalized address, so a card whose
  // zpid doesn't match (e.g. multi-unit listings) can still be enriched.
  function buildJsonIndex() {
    const byZpid = new Map();
    const byAddr = new Map();
    for (const it of jsonListings()) {
      if (it.zpid) byZpid.set(it.zpid, it);
      const k = normAddr(it.address);
      if (k) byAddr.set(k, it);
    }
    return { byZpid, byAddr };
  }

  // ---- DOM (source of truth for the on-screen set) -------------------------

  // Scope scraping to the main search-results list so we don't pick up
  // "similar homes" carousels, map popups, or other sections that reuse the
  // same card markup.
  function resultsContainer() {
    return (
      document.querySelector("#grid-search-results") ||
      document.querySelector('[data-test="search-list"]') ||
      document.querySelector("main ul.photo-cards") ||
      document.querySelector("ul.photo-cards") ||
      document
    );
  }

  function selectCards() {
    const root = resultsContainer();
    let nodes = root.querySelectorAll('[data-test="property-card"]');
    if (!nodes.length) nodes = root.querySelectorAll('article[id^="zpid_"]');
    if (!nodes.length) nodes = root.querySelectorAll("li article");
    return Array.from(new Set(nodes)); // dedupe overlapping selector matches
  }

  function cardZpid(card) {
    if (card.id) {
      const m = card.id.match(/zpid[_-]?(\d+)/i) || card.id.match(/(\d+)/);
      if (m) return m[1];
    }
    const link = card.querySelector('a[href*="zpid"], a[data-test="property-card-link"]');
    if (link && link.href) {
      const m = link.href.match(/(\d+)_zpid/);
      if (m) return m[1];
    }
    return null;
  }

  // Derive the address from the listing link when the dedicated element is
  // missing: prefer its aria-label, else decode it from the /homedetails/ URL
  // slug (e.g. .../123-Main-St-Milwaukee-WI-53202/12345_zpid/).
  function addressFromLink(card) {
    const link =
      card.querySelector('a[data-test="property-card-link"]') ||
      card.querySelector('a[href*="/homedetails/"]');
    if (!link) return "";
    const label = (link.getAttribute("aria-label") || "").trim();
    if (label && /\d/.test(label) && label.length > 6) return label;
    const href = link.getAttribute("href") || link.href || "";
    const m = href.match(/\/homedetails\/(.+?)\/\d+_zpid/);
    if (m && m[1] && !/^\d+$/.test(m[1])) {
      return decodeURIComponent(m[1]).replace(/-/g, " ").trim();
    }
    return "";
  }

  function cardAddress(card) {
    const el =
      card.querySelector('address[data-test="property-card-addr"]') ||
      card.querySelector("address");
    if (el && el.textContent.trim()) return el.textContent.trim();
    return addressFromLink(card);
  }

  function cardUrl(card) {
    const link =
      card.querySelector('a[data-test="property-card-link"]') ||
      card.querySelector('a[href*="/homedetails/"]');
    return link ? link.href || "" : "";
  }

  // Find the asking price in the card's text when the dedicated element is
  // missing. Takes the first "$N,NNN" that isn't a "/mo" figure (those are
  // rent estimates, not the asking price).
  // Match a price token, requiring proper thousands grouping (or no commas)
  // so digits in adjacent text can't inflate it (e.g. "$300,000" next to a
  // stat must not become "$300,0003" -> $3,000,003). Skips "/mo" rent figures.
  function priceToken(text) {
    if (text == null) return null;
    const re = /\$\s?(?:\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*([KM])?\s*(\/\s*mo)?/gi;
    let m;
    while ((m = re.exec(text))) {
      if (m[2]) continue; // "/mo" -> rent, skip
      const val = parsePrice(m[0].replace(/\/\s*mo/i, ""));
      if (val != null && val > 0) return val;
    }
    return null;
  }

  function cardPrice(card) {
    const el =
      card.querySelector('[data-test="property-card-price"]') ||
      card.querySelector('span[class*="Price"]');
    if (el) {
      const p = priceToken(el.textContent);
      if (p != null) return p;
    }
    return priceToken(card.textContent);
  }

  function parseFromDom(index) {
    const listings = [];
    const seen = new Set();
    for (const card of selectCards()) {
      const zpid = cardZpid(card);
      const domAddr = cardAddress(card);
      // Enrich from the JSON record (rich fields like Rent Zestimate): match by
      // zpid first, then fall back to address (covers multi-unit / id mismatches).
      const base =
        (zpid && index.byZpid.get(zpid)) ||
        (domAddr && index.byAddr.get(normAddr(domAddr))) ||
        emptyListing();
      const address = domAddr || base.address;
      const domPrice = cardPrice(card);
      const price = domPrice != null ? domPrice : base.price;

      // Skip only cards with no usable info at all (e.g. promo / skeleton
      // cards). Anything with an address or a price is kept and populated.
      if (!address && price == null) continue;

      // Dedupe: the same listing can appear more than once (list + map, etc.).
      const key = zpid || address || `price:${price}`;
      if (seen.has(key)) continue;
      seen.add(key);

      listings.push({
        address,
        zip: extractZip(address) || base.zip,
        price,
        taxAnnual: null,
        hoaMonthly: null,
        beds: base.beds,
        sqft: base.sqft,
        rentEstimate: base.rentEstimate,
        url: cardUrl(card) || base.url || "",
      });
    }
    return listings;
  }

  function parseListings() {
    // JSON is used ONLY to enrich the visible cards (by zpid/address). We never
    // emit rows straight from the JSON block: it's a stale snapshot from the
    // initial page load and would inject listings from a previous search.
    const index = buildJsonIndex();
    const listings = parseFromDom(index);

    if (!listings.length) {
      const nCards = selectCards().length;
      throw new Error(
        `No visible Zillow result cards could be read (cards seen: ${nCards}). ` +
          "Zillow may be showing a verification / anti-bot page, or this is not " +
          "a search results page. Scroll the results once and retry."
      );
    }
    return listings.filter((l) => l.address || l.price != null);
  }

  window.__screenerAdapters["zillow.com"] = { site: "zillow", parseListings };
})();
