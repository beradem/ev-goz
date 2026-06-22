// ForSaleByOwner (forsalebyowner.com) adapter.
//
// Exports parseListings() -> normalized listing array (PRD §4). Registers on
// window.__screenerAdapters by hostname. Independent of the other adapters.
//
// FSBO listings often omit tax/rent (PRD §4) — that's fine, the calc fallbacks
// handle it. Like Shorewest, this uses a site-agnostic strategy: detail-link
// discovery plus price-anchored discovery, with pattern-based address parsing.

(() => {
  window.__screenerAdapters = window.__screenerAdapters || {};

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

  function clean(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function extractZip(addr) {
    if (!addr) return "";
    const matches = String(addr).match(/\b\d{5}\b/g);
    return matches ? matches[matches.length - 1] : "";
  }

  // Match a price token, requiring proper thousands grouping (or no commas at
  // all) so digits from adjacent text can't inflate the value (e.g. a "$300,000"
  // glued to a following number must not become "$300,0003" -> $3,000,003).
  // Skips "/mo" figures (those are rent, not the asking price).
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
      card.querySelector('[class*="price" i]') ||
      card.querySelector('[data-testid*="price" i]');
    if (el) {
      const p = priceToken(el.textContent);
      if (p != null) return p;
    }
    return priceToken(card.textContent);
  }

  // Zip-anchored address: street start (incl. WI grid like "W156N8400"), any
  // text up to "ST 12345", with flexible comma usage.
  const ADDR_RE =
    /(?<![\w,])[A-Za-z]?\d+[A-Za-z]?\d*.{2,100}?[A-Z]{2}\s*\d{5}(?:-\d{4})?\b/;

  function titleCase(s) {
    return s.replace(/\b\w/g, (c) => c.toUpperCase());
  }

  // Remove price tokens so the address regex can connect a street to its
  // city/zip even when the price sits between them in the card's text.
  function stripPrices(t) {
    return clean(t).replace(
      /\$\s?\d[\d,]*(?:\.\d+)?\s*[KM]?(?:\s*\/\s*mo)?/gi,
      " "
    );
  }

  // Recover the address from a link: aria-label/title first, else from a URL
  // path segment that decodes to an address with a zip.
  function addressFromLinks(card) {
    const links = card.tagName === "A" ? [card] : Array.from(card.querySelectorAll("a[href]"));
    for (const link of links) {
      const label = link.getAttribute("aria-label") || link.getAttribute("title") || "";
      if (/\b\d{5}\b/.test(label) && /[a-z]/i.test(label)) return clean(label);
    }
    for (const link of links) {
      const href = link.getAttribute("href") || link.href || "";
      for (const seg of href.split("?")[0].split("/").filter(Boolean)) {
        const s = decodeURIComponent(seg).replace(/[-_]/g, " ").trim();
        if (/\b\d{5}\b/.test(s) && /[a-z]/i.test(s) && s.split(" ").length >= 3) {
          return titleCase(s);
        }
      }
    }
    return "";
  }

  function cardAddress(card) {
    const el =
      card.querySelector("address") ||
      card.querySelector('[class*="address" i]') ||
      card.querySelector('[data-testid*="address" i]');
    if (el && clean(el.textContent)) return clean(el.textContent);

    const m = stripPrices(card.textContent).match(ADDR_RE);
    if (m) return clean(m[0]);

    return addressFromLinks(card);
  }

  function numFromText(text, re) {
    const m = (text || "").match(re);
    return m ? parsePrice(m[1]) : null;
  }

  function normKey(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  // The listing's detail URL is the most reliable identity: both the list-view
  // and map-view copies of a listing point to the same href.
  function listingHref(card) {
    const links = card.tagName === "A" ? [card] : Array.from(card.querySelectorAll("a[href]"));
    for (const link of links) {
      const href = (link.getAttribute("href") || link.href || "")
        .split("?")[0]
        .split("#")[0];
      if (/\/listing|\/property|\/home|\b\d{5}\b/i.test(href)) return href.toLowerCase();
    }
    return "";
  }

  function looksLikeSalePrice(t) {
    return /^\$[\d,]{4,}(?:\.\d+)?$/.test(t.trim());
  }

  // Discovery 1: each detail link -> its nearest card-like ancestor.
  function cardsFromLinks() {
    const links = document.querySelectorAll(
      'a[href*="/listing"], a[href*="property"], a[href*="/home"]'
    );
    const set = new Set();
    for (const link of links) {
      const card = link.closest("li, article, [class*='card' i], div") || link;
      set.add(card);
    }
    return [...set];
  }

  // Discovery 2: each sale price -> ancestor that also has a link and a zip.
  function cardsFromPrices() {
    const set = new Set();
    const candidates = document.querySelectorAll(
      "span, div, p, strong, b, h1, h2, h3, h4"
    );
    for (const el of candidates) {
      if (!looksLikeSalePrice(el.textContent || "")) continue;
      let node = el;
      for (let i = 0; i < 6 && node.parentElement; i++) {
        node = node.parentElement;
        if (node.querySelector("a[href]") && /\b\d{5}\b/.test(node.textContent || "")) {
          set.add(node);
          break;
        }
      }
    }
    return [...set];
  }

  function selectCards() {
    const nodes = document.querySelectorAll(
      '[class*="listing" i], [class*="property-card" i], [class*="propertyCard" i], ' +
        '[data-testid*="listing" i], article'
    );
    const known = Array.from(new Set(nodes)).filter(
      (n) => cardPrice(n) != null && cardAddress(n)
    );
    if (known.length) return known;

    const linked = cardsFromLinks().filter(
      (n) => cardPrice(n) != null && cardAddress(n)
    );
    if (linked.length) return linked;

    return cardsFromPrices();
  }

  function parseListings() {
    const cards = selectCards();
    const listings = [];
    const seen = new Set();
    for (const card of cards) {
      const address = cardAddress(card);
      const price = cardPrice(card);
      if (!address && price == null) continue;

      const key = listingHref(card) || normKey(address) || `price:${price}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const text = card.textContent || "";
      const link =
        (card.tagName === "A" && card) ||
        card.querySelector('a[href*="/listing"], a[href*="property"], a[href*="/home"]') ||
        card.querySelector("a[href]");
      listings.push({
        address,
        zip: extractZip(address) || extractZip(text),
        price,
        taxAnnual: null,
        hoaMonthly: null,
        beds: numFromText(text, /([\d.]+)\s*(?:beds?|br)\b/i),
        sqft: numFromText(text, /([\d,]+)\s*sq\.?\s*ft/i),
        rentEstimate: null,
        url: link ? link.href || "" : "",
      });
    }

    if (!listings.length) {
      const priced = Array.from(
        document.querySelectorAll("span, div, p, strong, b, h1, h2, h3, h4")
      ).filter((el) => looksLikeSalePrice(el.textContent || "")).length;
      throw new Error(
        `No ForSaleByOwner listings found (cards: ${cards.length}, price-like elements: ${priced}). ` +
          (priced === 0
            ? "No sale prices on the page — likely not a search results page or an anti-bot page."
            : "Prices found but couldn't pair them with addresses — the markup may differ.") +
          " Scroll the results once and retry."
      );
    }
    return listings.filter((l) => l.address || l.price != null);
  }

  window.__screenerAdapters["forsalebyowner.com"] = { site: "fsbo", parseListings };
})();
