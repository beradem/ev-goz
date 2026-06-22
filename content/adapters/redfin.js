// Redfin adapter.
//
// Exports parseListings() -> normalized listing array (PRD §4). Registers on
// window.__screenerAdapters by hostname. Independent of the other adapters.
//
// Strategy mirrors Zillow: the visible result cards are the source of truth
// (Redfin is also an SPA, so any embedded JSON goes stale on in-page search).
// Address falls back to the /home/ link slug, price to the card's text.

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

  function homeLink(card) {
    if (card.tagName === "A" && /\/home\//.test(card.getAttribute("href") || "")) return card;
    return card.querySelector('a[href*="/home/"]');
  }

  // Redfin listing URL: /WI/Milwaukee/123-Main-St-53202/home/12345
  function addressFromLink(card) {
    const link = homeLink(card);
    if (!link) return "";
    const label = (link.getAttribute("aria-label") || link.getAttribute("title") || "").trim();
    if (label && /\d/.test(label) && label.length > 6) return label;
    const href = link.getAttribute("href") || link.href || "";
    const parts = href.split("?")[0].split("/").filter(Boolean);
    const hi = parts.indexOf("home");
    if (hi >= 1) {
      const street = (parts[hi - 1] || "").replace(/-/g, " ").trim();
      const city = (parts[hi - 2] || "").replace(/-/g, " ").trim();
      const state = (parts[hi - 3] || "").trim();
      const tail = [city, state].filter(Boolean).join(", ");
      return [street, tail].filter(Boolean).join(", ");
    }
    return "";
  }

  function cardAddress(card) {
    const el =
      card.querySelector('[data-rf-test-id="abp-streetLine"]') ||
      card.querySelector(".bp-Homecard__Address") ||
      card.querySelector(".homeAddressV2") ||
      card.querySelector("address") ||
      card.querySelector('[class*="Address"]');
    if (el && el.textContent.trim()) return el.textContent.trim();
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
      card.querySelector('[data-rf-test-id="abp-price"]') ||
      card.querySelector(".bp-Homecard__Price--value") ||
      card.querySelector(".homecardV2Price") ||
      card.querySelector('[class*="Price"]');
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
    const link = homeLink(card);
    const href = link ? link.getAttribute("href") || link.href || "" : "";
    const m = href.match(/\/home\/(\d+)/);
    return m ? m[1] : null;
  }

  function selectCards() {
    const root =
      document.querySelector(".HomeCardsContainer") ||
      document.querySelector('[data-rf-test-id="react-results"]') ||
      document.querySelector(".PhotosView") ||
      document;
    let nodes = root.querySelectorAll(".HomeCardContainer");
    if (!nodes.length) nodes = root.querySelectorAll(".bp-Homecard");
    if (!nodes.length) nodes = root.querySelectorAll('[class*="HomeCard"]');
    return Array.from(new Set(nodes));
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
      const link = homeLink(card);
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
      throw new Error(
        `No Redfin result cards found (cards seen: ${cards.length}). Redfin may ` +
          "have changed its markup, this isn't a search results page, or an " +
          "anti-bot page is showing. Scroll the results once and retry."
      );
    }
    return listings.filter((l) => l.address || l.price != null);
  }

  window.__screenerAdapters["redfin.com"] = { site: "redfin", parseListings };
})();
