# Ev Goz

A Chrome (Manifest V3) extension that screens for-sale real-estate listings for
investment potential. While you're on a supported search-results page, click the
toolbar button to scrape every visible listing, run an investment analysis on
each, and download an Excel workbook — one row per property — with purchase
costs, rental-return metrics, an area cap-rate benchmark, and an optional AI
"best buys" analysis.

Vanilla JS, no framework. Full spec in
[`PRD-real-estate-screener-extension.md`](PRD-real-estate-screener-extension.md).

## Supported sites
Zillow, Redfin, Realtor.com, Shorewest, ForSaleByOwner.

## Features
- One click → downloaded `.xlsx` (Listings, optional AI Analysis, Assumptions sheets).
- Per-listing metrics: NOI, cap rate, cash-on-cash, IRR, equity multiple.
- Editable assumptions panel (down payment, rate, vacancy, etc.).
- Area cap-rate benchmark via RentCast `/markets` (per-zip, cached).
- Recommendation column: **negative / positive / best possible** (best = AI-picked).
- Optional AI buy analysis (Groq Llama or Google Gemini) with the top picks
  rendered as a full-metrics table.
- Clickable addresses linking to the live listing.
- Zillow detail-page enrichment for top picks (real HOA / tax / rent).

## Install (unpacked)
1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. **Load unpacked** → select this folder.

## Settings
Open the extension → **Settings** to set assumptions and paste API keys. Keys are
stored only on your device (`chrome.storage.local`) — never in code, git, or the
spreadsheet:
- **RentCast** (free) — area cap-rate benchmark.
- **Groq** (free) or **Gemini** — the AI buy analysis.

## Tests
Pure calculation logic is unit-tested:

```
node --test
```

## Disclaimer
A personal-use screening tool. The Buy/Don't-Buy output is a transparent
heuristic plus AI commentary — **not financial advice**.
