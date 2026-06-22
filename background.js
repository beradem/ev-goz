// Service worker (Manifest V3).
//
// Owns all RentCast network access so the key never leaves this context (no CORS
// either — host_permissions covers api.rentcast.io). The popup asks for a zip's
// market data by message; we reply with area numbers only, never the key.

importScripts("lib/rentcast.js", "lib/llm.js", "lib/zdetail.js");

chrome.runtime.onInstalled.addListener(() => {
  console.log("Ev Goz installed.");
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Defense in depth: only handle messages originating from this extension.
  if (!sender || sender.id !== chrome.runtime.id) return;

  if (msg && msg.type === "rentcastMarket") {
    RentCast.getMarket(msg.zip)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, reason: "error" }));
    return true; // keep the channel open for the async response
  }

  // Fetch detail pages (HOA / tax / rent) for the top picks. Returns an array
  // aligned to msg.items: [{ url, hoaMonthly, taxAnnual, rentEstimate }].
  if (msg && msg.type === "fetchDetails") {
    ZDetail.fetchDetails(msg.items || [])
      .then(sendResponse)
      .catch(() => sendResponse([]));
    return true;
  }

  // The popup awaits this so it can fold the analysis into the spreadsheet.
  if (msg && msg.type === "analyzeListings") {
    LLM.analyze(msg.listings, msg.assumptions)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, reason: "error", message: String(e) }));
    return true; // keep the channel open for the async response
  }
});
