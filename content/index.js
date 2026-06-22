// Content engine: hostname -> pick adapter -> scrape -> return normalized
// listings. Injected (after the adapter files) by the popup via
// chrome.scripting; exposes autoScroll() + scrape() for the popup to call.
//
// Virtualized lists (e.g. Zillow) unmount off-screen cards as you scroll, so a
// scrape only at the end would miss most of them. We instead ACCUMULATE: the
// adapter is run repeatedly during the scroll and results are merged (deduped),
// capturing cards before they're recycled.

(() => {
  function pickAdapter(host) {
    const adapters = window.__screenerAdapters || {};
    const h = host.replace(/^www\./, "");
    for (const key of Object.keys(adapters)) {
      if (h === key || h.endsWith("." + key) || h.endsWith(key)) {
        return adapters[key];
      }
    }
    return null;
  }

  const acc = new Map(); // dedupe key -> normalized listing (persists this run)
  const FIELDS = ["address", "zip", "price", "taxAnnual", "hoaMonthly", "beds", "sqft", "rentEstimate", "url"];

  function keyOf(l) {
    const a = (l.address || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return a || (l.price != null ? `p:${l.price}` : "");
  }

  function mergeOne(l) {
    const k = keyOf(l);
    if (!k) return;
    if (!acc.has(k)) {
      acc.set(k, { ...l });
      return;
    }
    // Fill any gaps from later sightings of the same listing.
    const cur = acc.get(k);
    for (const f of FIELDS) {
      if ((cur[f] == null || cur[f] === "") && l[f] != null && l[f] !== "") cur[f] = l[f];
    }
  }

  // Run the adapter now and merge whatever is currently in the DOM. Swallows
  // mid-scroll "no cards" errors — those are surfaced only by scrape().
  function collect() {
    const adapter = pickAdapter(location.hostname);
    if (!adapter) return;
    try {
      for (const l of adapter.parseListings()) mergeOne(l);
    } catch (e) {
      /* transient during scroll */
    }
  }

  async function autoScroll() {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    function pickScroller() {
      let best = null;
      let bestH = 0;
      for (const el of document.querySelectorAll("div, main, section, ul")) {
        const oy = getComputedStyle(el).overflowY;
        if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 400) {
          if (el.scrollHeight > bestH) {
            bestH = el.scrollHeight;
            best = el;
          }
        }
      }
      return best;
    }

    const scroller = pickScroller();
    collect(); // capture what's visible before scrolling
    let last = -1;
    let stable = 0;
    const start = Date.now();
    // Step down by a viewport at a time (not jump to bottom) so virtualized
    // cards render and get collected before being recycled.
    for (let i = 0; i < 120 && Date.now() - start < 25000; i++) {
      const step = Math.max(window.innerHeight * 0.9, 400);
      if (scroller) scroller.scrollTop += step;
      else window.scrollBy(0, step);
      await sleep(400);
      collect();
      const pos = scroller ? scroller.scrollTop + scroller.clientHeight : window.scrollY + window.innerHeight;
      const max = scroller ? scroller.scrollHeight : document.documentElement.scrollHeight;
      if (pos >= max - 5) {
        if (++stable >= 3) break; // reached the end and it stopped growing
      } else {
        stable = 0;
      }
      last = max;
    }
    window.scrollTo(0, 0);
    if (scroller) scroller.scrollTop = 0;
    await sleep(300);
    collect();
    return acc.size;
  }

  window.__realEstateScreener = {
    autoScroll,
    scrape() {
      const adapter = pickAdapter(location.hostname);
      if (!adapter) {
        return {
          error:
            `Unsupported site: ${location.hostname}. Open a supported listings ` +
            `page and try again.`,
        };
      }
      collect(); // final sweep
      const listings = [...acc.values()];
      if (listings.length) return { site: adapter.site, listings };

      // Nothing collected — run once more to surface the adapter's named error.
      try {
        return { site: adapter.site, listings: adapter.parseListings() };
      } catch (e) {
        return { error: `[${adapter.site} adapter] ${e.message}` };
      }
    },
  };
})();
