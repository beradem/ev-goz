// Realtor.com adapter.
//
// Exports parseListings() -> normalized listing array (PRD §4). Registers on
// window.__screenerAdapters by hostname. Independent of the other adapters.
//
// Same robust strategy as the other adapters: visible result cards are the
// source of truth; address falls back to the detail-link URL slug, price to the
// card's text.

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

  function extractZip(addr) {
    if (!addr) return "";
    const matches = String(addr).match(/\b\d{5}\b/g);
    return matches ? matches[matches.length - 1] : "";
  }

  function detailLink(card) {
    if (card.tagName === "A" && /realestateandhomes-detail/.test(card.getAttribute("href") || "")) {
      return card;
    }
    return card.querySelector('a[href*="/realestateandhomes-detail/"]');
  }

  // Realtor URL: /realestateandhomes-detail/123-Main-St_Milwaukee_WI_53202_M1234-56789
  function addressFromLink(card) {
    const link = detailLink(card);
    if (!link) return "";
    const href = link.getAttribute("href") || link.href || "";
    const m = href.match(/realestateandhomes-detail\/([^/?#]+)/);
    if (!m) return "";
    const parts = decodeURIComponent(m[1]).split("_");
    if (/^M\d/i.test(parts[parts.length - 1])) parts.pop(); // drop property id
    const zip = parts.find((p) => /^\d{5}$/.test(p)) || "";
    const street = (parts[0] || "").replace(/-/g, " ").trim();
    const cityState = parts
      .slice(1)
      .filter((p) => !/^\d{5}$/.test(p))
      .map((p) => p.replace(/-/g, " ").trim())
      .filter(Boolean)
      .join(", ");
    let addr = [street, cityState].filter(Boolean).join(", ");
    if (zip) addr += (addr ? " " : "") + zip;
    return addr;
  }

  function cardAddress(card) {
    const full =
      card.querySelector('[data-testid="card-address"]') ||
      card.querySelector('[data-label="pc-address"]');
    if (full && full.textContent.trim()) return full.textContent.trim();
    const a1 = card.querySelector('[data-testid="card-address-1"]');
    const a2 = card.querySelector('[data-testid="card-address-2"]');
    const joined = [a1 && a1.textContent.trim(), a2 && a2.textContent.trim()]
      .filter(Boolean)
      .join(", ");
    if (joined) return joined;
    return addressFromLink(card);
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
      card.querySelector('[data-testid="card-price"]') ||
      card.querySelector('[data-label="pc-price"]') ||
      card.querySelector('[class*="price" i]');
    if (el) {
      const p = parsePrice(el.textContent);
      if (p != null) return p;
    }
    return priceFromText(card);
  }

  function numFromText(text, re) {
    const m = (text || "").match(re);
    return m ? parsePrice(m[1]) : null;
  }

  function listingId(card) {
    const link = detailLink(card);
    const href = link ? link.getAttribute("href") || link.href || "" : "";
    const m = href.match(/(M\d+-\d+)/i);
    return m ? m[1] : null;
  }

  // Self-discovering fallback: every listing has a detail link, so use each
  // link's nearest card-like ancestor. Stable even when class names change.
  function cardsFromLinks() {
    const links = Array.from(
      document.querySelectorAll('a[href*="/realestateandhomes-detail/"]')
    );
    const set = new Set();
    for (const link of links) {
      const card =
        link.closest('[data-testid="card-content"], li, article') ||
        link.parentElement ||
        link;
      set.add(card);
    }
    return [...set];
  }

  function selectCards() {
    const nodes = document.querySelectorAll(
      '[data-testid="card-content"], li[data-testid="result-card"], ' +
        '[data-testid="property-card"], .BasePropertyCard'
    );
    const known = Array.from(new Set(nodes));
    if (known.length) return known;
    return cardsFromLinks();
  }

  function parseListings() {
    const cards = selectCards();
    const listings = [];
    const seen = new Set();
    for (const card of cards) {
      const address = cardAddress(card);
      const price = cardPrice(card);
      if (!address && price == null) continue;

      const id = listingId(card);
      const key = id || address || `price:${price}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const text = card.textContent || "";
      const link = detailLink(card);
      listings.push({
        address,
        zip: extractZip(address),
        price,
        taxAnnual: null,
        hoaMonthly: null,
        beds: numFromText(text, /([\d.]+)\s*beds?\b/i),
        sqft: numFromText(text, /([\d,]+)\s*sq\.?\s*ft/i),
        rentEstimate: null,
        url: link ? link.href || "" : "",
      });
    }

    if (!listings.length) {
      const links = document.querySelectorAll(
        'a[href*="/realestateandhomes-detail/"]'
      ).length;
      throw new Error(
        `No Realtor.com listings found (cards: ${cards.length}, detail links: ${links}). ` +
          (links === 0
            ? "No detail links on the page — likely an anti-bot / verification " +
              "page or not a search results page."
            : "Cards were found but couldn't be parsed — the markup may have changed.") +
          " Scroll the results once and retry."
      );
    }
    return listings.filter((l) => l.address || l.price != null);
  }

  window.__screenerAdapters["realtor.com"] = { site: "realtor", parseListings };
})();
