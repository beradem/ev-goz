// Shorewest adapter.
//
// Exports parseListings() -> normalized listing array (PRD §4). Registers on
// window.__screenerAdapters by hostname. Independent of the other adapters.
//
// Shorewest is a small regional brokerage with no well-known stable markup, so
// this leans on a site-agnostic strategy: find sale-price elements, climb to
// the card ancestor that also contains a link + a 5-digit zip, then read the
// address by pattern. A couple of Shorewest-likely selectors are tried first.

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

  function priceFromText(card) {
    const text = card.textContent || "";
    const re = /\$[\d,]+(?:\.\d+)?\s*(\+?\s*\/\s*mo)?/gi;
    let m;
    while ((m = re.exec(text))) {
      if (m[1]) continue; // "/mo" -> rent, skip
      const val = parsePrice(m[0]);
      if (val != null && val > 0) return val;
    }
    return null;
  }

  function cardPrice(card) {
    const el =
      card.querySelector('[class*="price" i]') ||
      card.querySelector('[data-testid*="price" i]');
    if (el) {
      const p = parsePrice(el.textContent);
      if (p != null && p > 0) return p;
    }
    return priceFromText(card);
  }

  // "123 Main St, Milwaukee, WI 53202" — also WI grid addresses like
  // "W156N8400 Pilgrim Rd, Menomonee Falls, WI 53051".
  const ADDR_RE = /[A-Za-z]?\d+[A-Za-z]?\d*[^,]*,\s*[A-Za-z .'-]+,\s*[A-Z]{2}\s*\d{5}/;

  function cardAddress(card) {
    const el =
      card.querySelector("address") ||
      card.querySelector('[class*="address" i]') ||
      card.querySelector('[data-testid*="address" i]');
    if (el && clean(el.textContent)) return clean(el.textContent);

    const m = clean(card.textContent).match(ADDR_RE);
    if (m) return m[0].trim();

    const link = card.querySelector("a[href]");
    const label = link && (link.getAttribute("aria-label") || link.getAttribute("title"));
    if (label && /\d/.test(label)) return clean(label);
    return "";
  }

  function numFromText(text, re) {
    const m = (text || "").match(re);
    return m ? parsePrice(m[1]) : null;
  }

  function looksLikeSalePrice(t) {
    const s = t.trim();
    return /^\$[\d,]{4,}(?:\.\d+)?$/.test(s); // $1,000+ and not a "/mo" figure
  }

  // Generic discovery: each sale price -> nearest ancestor that also has a link
  // and a zip (i.e. a real listing card).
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

      const key = (address || `price:${price}`).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      const text = card.textContent || "";
      const link = card.tagName === "A" ? card : card.querySelector("a[href]");
      listings.push({
        address,
        zip: extractZip(address),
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
        `No Shorewest listings found (cards: ${cards.length}, price-like elements: ${priced}). ` +
          (priced === 0
            ? "No sale prices on the page — likely not a search results page or an anti-bot page."
            : "Prices found but couldn't pair them with addresses — the markup may differ.") +
          " Scroll the results once and retry."
      );
    }
    return listings.filter((l) => l.address || l.price != null);
  }

  window.__screenerAdapters["shorewest.com"] = { site: "shorewest", parseListings };
})();
