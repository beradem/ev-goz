# PRD — Real Estate Deal Screener (Chrome Extension)

**Owner:** Bera **Status:** Draft v1.1 — ready for build (all five site adapters in scope for v1) **Purpose of this doc:** Hand to Claude Code as the build spec.

---

## 1\. Summary

A Chrome (Manifest V3) extension that adds a toolbar button. While the user is on a supported real‑estate search page, clicking the button scrapes every listing currently shown, runs an investment analysis on each, and downloads an Excel spreadsheet — one row per property — with key purchase costs, rental‑return metrics, an area cap‑rate benchmark, and a simple **Buy / Don't Buy** recommendation.

Primary users: Bera's parents (non‑technical), screening for‑sale residential listings for investment potential.

---

## 2\. Goals & non‑goals

**Goals**

- One click on a supported listings page → downloaded `.xlsx`.  
- Ship adapters for **all five** target sites (Zillow, Redfin, Realtor.com, Shorewest, ForSaleByOwner) in v1.  
- Each row \= one property; columns include the requested cost \+ return metrics.  
- A defensible **Buy / Don't Buy** call based on cap rate vs. the local (zip‑level) average cap rate.  
- All return math driven by a small, editable **Assumptions** panel.  
- Works offline for the math; only the area benchmark \+ rent fallback need the network.

**Non‑goals (v1)**

- Not "every website on the internet." Only the adapters we ship (see §4). Architecture supports adding more.  
- Not true closed‑sale comps per zip. Area benchmark uses RentCast **market‑listing averages** (a list‑based proxy), not recorded sale prices.  
- No backend server, no user accounts, no cloud storage. Everything runs client‑side in the browser.  
- Not financial advice. The recommendation is a transparent heuristic, clearly labeled.

---

## 3\. User flow

1. User browses a search/results page on a supported site (e.g., a Zillow search for a city/zip).  
2. User clicks the extension button.  
3. Extension detects the site, scrolls to load all results in the list, and scrapes each listing card.  
4. For each listing it resolves rent, computes the metrics, and looks up the area benchmark (one cached call per unique zip).  
5. A `.xlsx` file downloads automatically. A small popup shows status ("Found 38 listings — analyzing… done").  
6. User opens the spreadsheet. A second tab/sheet lists the exact assumptions used.

---

## 4\. Supported sites (adapter architecture)

Each site has its own **adapter** (a parser module keyed by hostname). **All five adapters are required for v1.** The core engine is identical across sites and adapters are independent, so implement and verify them one at a time in the order below — this is execution sequencing, not a reduction of scope.

| Order | Site | Hostname | Notes |
| :---- | :---- | :---- | :---- |
| 1 | Zillow | zillow.com | Largest inventory; often exposes a Rent Zestimate we can reuse. |
| 2 | Redfin | redfin.com | Clean, structured listing data. |
| 3 | Realtor.com | realtor.com | Broad MLS‑fed coverage. |
| 4 | Shorewest | shorewest.com | Regional brokerage (WI). |
| 5 | For Sale By Owner | forsalebyowner.com | Often missing tax/rent → relies on fallbacks. |

**Adapter contract.** Each adapter exports `parseListings()` returning a normalized array:

{

  address: string,      // full street address

  zip: string,          // 5-digit; derive from address if not separate

  price: number,        // asking price

  taxAnnual: number|null,   // annual property tax if shown

  hoaMonthly: number|null,  // if shown

  beds: number|null,

  sqft: number|null,

  rentEstimate: number|null // page's monthly rent estimate if shown

}

If a site changes its HTML, only its adapter breaks — log a clear error naming the adapter.

---

## 5\. Data resolution rules

**Rent (monthly), in order:**

1. Page's rent estimate if present (e.g., Zillow Rent Zestimate).  
2. Else RentCast `/markets` average rent for the listing's **zip \+ bedroom count** (already fetched for the benchmark — no extra per‑listing call).  
3. Else fallback: `price × rentToPriceMonthlyPct` (default 0.7%).

Record which source was used in a **Rent Source** column.

**Property tax (annual):** scraped if shown; else `price × propertyTaxRatePct` (default 1.1%).

**HOA (monthly):** scraped if shown; else 0\.

---

## 6\. Assumptions panel (Settings → `chrome.storage.sync`)

All editable, with defaults:

| Key | Default | Meaning |
| :---- | :---- | :---- |
| downPaymentPct | 25% | Down payment |
| interestRatePct | 7.0% | Mortgage rate (editable — check current) |
| loanTermYears | 30 | Amortization |
| vacancyPct | 7% | Vacancy allowance |
| maintenancePct | 5% | Maintenance, % of gross rent |
| managementPct | 8% | Property mgmt, % of gross rent |
| insurancePct | 0.5% | Insurance, % of price/yr |
| propertyTaxRatePct | 1.1% | Tax fallback when not shown |
| otherOpexAnnual | $0 | Misc operating expense |
| appreciationPct | 3% | Annual price growth |
| rentGrowthPct | 2% | Annual rent growth |
| expenseGrowthPct | 2% | Annual expense growth |
| sellingCostsPct | 6% | Cost to sell at exit |
| holdPeriodYears | 5 | Hold horizon for IRR/equity multiple |
| closingCostsPct | 3% | Closing costs (added to cash invested) |
| rentToPriceMonthlyPct | 0.7% | Rent fallback ratio |
| capRateMarginPct | 0% | Extra margin a listing must beat area by to earn "Buy" |
| rentcastApiKey | "" | RentCast API key |

---

## 7\. Calculation spec (implement in a pure, unit‑tested `calc.js`)

All cap‑rate math assumes a **cash purchase** (NOI excludes mortgage). Financing only affects cash‑on‑cash, IRR, and equity multiple.

**Year‑1 operating numbers**

GSR  \= rentMonthly × 12                          // gross scheduled rent

EGI  \= GSR × (1 − vacancyPct)                     // effective gross income

OpEx \= taxAnnual \+ insurancePct×price

       \+ hoaMonthly×12

       \+ GSR×maintenancePct \+ GSR×managementPct

       \+ otherOpexAnnual

NOI  \= EGI − OpEx

capRate \= NOI / price

**Financing & cash invested**

loan        \= price × (1 − downPaymentPct)

cashInvested \= price × downPaymentPct \+ price × closingCostsPct

r \= interestRatePct/100/12 ;  n \= loanTermYears × 12

monthlyPI \= loan\>0 ? (r\>0 ? loan×r/(1−(1+r)^(−n)) : loan/n) : 0

ADS \= monthlyPI × 12                              // annual debt service

**Cash‑on‑cash (year 1\)**

CF1 \= NOI − ADS

cashOnCash \= CF1 / cashInvested

**Multi‑year model for IRR & equity multiple (t \= 1..H, H \= holdPeriodYears)**

EGI\_t  \= EGI  × (1 \+ rentGrowthPct)^(t−1)

OpEx\_t \= OpEx × (1 \+ expenseGrowthPct)^(t−1)

NOI\_t  \= EGI\_t − OpEx\_t

CF\_t   \= NOI\_t − ADS

// Exit at end of year H

salePrice    \= price × (1 \+ appreciationPct)^H

sellingCosts \= salePrice × sellingCostsPct

loanBalance  \= r\>0 ? loan × ((1+r)^n − (1+r)^(H×12)) / ((1+r)^n − 1\)

                   : loan × (1 − (H×12)/n)

netSale      \= salePrice − sellingCosts − loanBalance

// Cash flow vector

CF\[0\] \= −cashInvested

CF\[t\] \= CF\_t                 for t \= 1..H−1

CF\[H\] \= CF\_H \+ netSale

IRR \= solve NPV(CF, rate) \= 0   // bisection or Newton; return null if no sign change

equityMultiple \= (Σ\_{t=1..H} CF\_t \+ netSale) / cashInvested

Guardrails: if `cashInvested = 0` (100% down) → cash‑on‑cash & equity multiple use total invested \= price × closingCostsPct \+ price; if IRR has no solution → output "n/a".

---

## 8\. Area benchmark & recommendation

**Per unique zip on screen** (cache results for the session):

GET https://api.rentcast.io/v1/markets?zipCode={ZIP}   (header: X-Api-Key)

areaPrice \= saleData.medianPrice        // median to reduce skew

areaRent  \= rentalData.averageRent      // by bedroom count if available

// Same assumptions as above:

areaGSR  \= areaRent × 12

areaEGI  \= areaGSR × (1 − vacancyPct)

areaOpEx \= areaPrice×propertyTaxRatePct \+ areaPrice×insurancePct

           \+ areaGSR×(maintenancePct \+ managementPct)

areaNOI  \= areaEGI − areaOpEx

areaCapRate \= areaNOI / areaPrice

**Recommendation**

if (capRate is null OR areaCapRate is null) → "INSUFFICIENT DATA"

else if (capRate \> areaCapRate \+ capRateMarginPct) → "BUY"

else → "DON'T BUY"

Caching: store `{zip → areaCapRate}` in memory per run and in `chrome.storage` for the day to conserve the RentCast free tier (\~50 calls/month). If the key is missing or the quota is hit, skip the benchmark, fall back to the rent ratio, and mark recommendation "INSUFFICIENT DATA".

---

## 9\. Spreadsheet output

Library: **SheetJS** (bundled, no CDN). File: `listings-{site}-{YYYY-MM-DD}.xlsx`.

**Sheet 1 — "Listings"** (one row per property):

| \# | Column | Notes |
| :---- | :---- | :---- |
| 1 | Address |  |
| 2 | Zip |  |
| 3 | Asking Price | currency |
| 4 | Property Tax (annual) | currency |
| 5 | HOA (monthly) | currency |
| 6 | Est. Monthly Rent | currency |
| 7 | Rent Source | page / RentCast / ratio |
| 8 | NOI (annual) | currency |
| 9 | Cap Rate | % |
| 10 | Cash‑on‑Cash | % |
| 11 | IRR | % (or "n/a") |
| 12 | Equity Multiple | × |
| 13 | Area Avg Cap Rate | % |
| 14 | Recommendation | BUY / DON'T BUY / INSUFFICIENT DATA |

Conditional formatting: green for BUY, red for DON'T BUY.

**Sheet 2 — "Assumptions"**: dump every setting \+ the run date, so results are reproducible.

---

## 10\. Technical architecture (Manifest V3)

manifest.json        // permissions: activeTab, scripting, storage;

                     // host\_permissions: the 5 sites \+ https://api.rentcast.io/\*

background.js        // service worker; RentCast fetches (avoids CORS), caching

content/

  index.js           // hostname → pick adapter → scrape → return normalized listings

  adapters/zillow.js, redfin.js, realtor.js, shorewest.js, fsbo.js

lib/

  calc.js            // pure functions: noi, capRate, cashOnCash, irr, equityMultiple

  rentcast.js        // /markets fetch \+ cache \+ key handling

  export.js          // build workbook (SheetJS) → trigger download

popup/               // "Download spreadsheet" button \+ status \+ link to options

options/             // assumptions form → chrome.storage.sync

test/                // unit tests for calc.js against a reference spreadsheet

Scraping pagination: auto‑scroll the results list until no new cards load or a cap (e.g., 200\) is reached; only what's in the DOM can be captured.

---

## 11\. Edge cases & error handling

- **Unknown site / no listings found:** popup message, no download.  
- **Missing rent/tax/HOA:** apply fallbacks; reflect in Rent Source / leave tax computed.  
- **No RentCast key or quota exceeded:** skip area benchmark, use rent ratio, mark "INSUFFICIENT DATA"; still export everything else.  
- **Thin/non‑disclosure zips:** RentCast may return no data → "INSUFFICIENT DATA" for that row's benchmark.  
- **Negative or undefined IRR:** output "n/a", don't crash.  
- **Site HTML changes:** adapter logs a named error; other sites unaffected.

---

## 12\. Milestones (suggested build order)

- **M0 — Skeleton:** MV3 extension \+ popup button. Zillow adapter scrapes Address \+ Price → CSV download.  
- **M1 — Calc engine:** Assumptions options page; NOI, cap rate, cash‑on‑cash; `.xlsx` via SheetJS; Assumptions sheet.  
- **M2 — Returns:** IRR \+ equity multiple multi‑year model; unit tests vs. a reference spreadsheet.  
- **M3 — Benchmark:** RentCast `/markets` per‑zip with caching; area cap rate \+ Recommendation; rent fallback chain.  
- **M4 — Remaining adapters (all required for v1):** Redfin, Realtor.com, Shorewest, ForSaleByOwner (Zillow already done in M0). Each adapter is independent — build and verify one at a time. **v1 is not complete until all five sites pass.**  
- **M5 — Polish:** auto‑scroll pagination, conditional formatting, error toasts, quota handling.  
- **M6 — AI buy‑recommendation agent (post‑v1):** an LLM "agent" that ingests every column of the analyzed listings and ranks the best investment buys with professional reasoning. See §16.

---

## 13\. Acceptance criteria

- On a Zillow results page, clicking the button downloads an `.xlsx` within \~10s, one row per visible listing.  
- All 14 columns present and populated, or clearly flagged.  
- Cap rate, cash‑on‑cash, IRR, and equity multiple match a hand‑checked reference spreadsheet (within rounding) for a known test listing \+ assumption set.  
- Recommendation \= BUY **iff** listing cap rate \> area cap rate \+ margin.  
- **v1 ships only when all five sites — Zillow, Redfin, Realtor.com, Shorewest, ForSaleByOwner — pass the same acceptance tests.**  
- Changing an assumption and re‑running visibly changes the outputs.

---

## 14\. Open questions / decisions to confirm

- Area price: **median** (recommended) vs. average?  
- Refine area rent by **bedroom count** when available? (recommended yes)  
- Add a **margin** to the buy rule (e.g., must beat area by 0.5%)? Default 0\.  
- Upgrade to a **paid RentCast tier** if zip lookups exceed \~50/month?  
- v1 is **for‑sale only** — handle for‑rent pages later?

---

## 15\. Legal / compliance note

Automated scraping may conflict with some sites' Terms of Service, and sites use anti‑bot measures that can break adapters. This is a **personal‑use** screening tool. The Buy/Don't‑Buy output is a transparent cap‑rate heuristic, **not financial advice**.  

---

## 16\. M6 — AI buy‑recommendation agent (post‑v1)

**Goal:** after the listings are scraped and analyzed, hand the full table (all 14 columns + the assumptions used) to an LLM acting as a senior real‑estate investment analyst, and have it rank the strongest buys with clear, professional reasoning — the kind of qualitative read a real estate firm would add on top of the raw metrics.

**Model:** **Google Gemini Flash** via the Google AI Studio free tier, with built‑in **Google Search grounding** so the agent can pull live neighborhood / market / school / crime / appreciation context. (Chosen for: free tier + native web search in a single call. Groq / OpenRouter free models lack built‑in search; Claude Haiku is a higher‑quality paid alternative.)

**Shape (v1 of the agent):** a single **grounded call**, not a multi‑step tool loop — simpler and lighter on free‑tier quota. Can grow into a true agentic loop later.

**System prompt:** persona = senior investment analyst. Method: weigh cap rate vs. the area benchmark, cash‑on‑cash, IRR, equity multiple, price‑to‑rent; use search for location/market context; surface risks (condition unknown, vacancy, thin data); output a ranked shortlist with rationale and caveats. Explicitly **not financial advice** (per §15).

**Architecture (mirror RentCast):** agent logic in `lib/llm.js`, run from the **background service worker** (avoids CORS, isolates the key). The Gemini API key is entered in Options, stored in `chrome.storage.local`, never logged, never written to the spreadsheet, never exposed to content scripts / popup. Add `host_permissions` for `https://generativelanguage.googleapis.com/*`.

**Inputs / limits:** send listings as JSON; **cap the number sent per run** (e.g. top N by cap rate) to respect free‑tier token / rate limits.

**Output:** an extra **"AI Analysis" sheet inside the same downloaded `.xlsx`** (not a separate tab/button) — the professional writeup of the few best buys, with search citations. It's part of the single "Download spreadsheet" action, gated by an "Include AI buy analysis" checkbox. Additionally, the **Address column in the Listings sheet is hyperlinked** to each listing's live URL (click to open). Adapters now capture a per‑listing `url`.

**Privacy note:** this sends listing data (incl. addresses) to a third‑party model — acceptable for personal use, but called out here explicitly.
