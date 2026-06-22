// AI buy-recommendation agent (PRD §16). Runs ONLY in the background service
// worker.
//
// SECURITY (same model as RentCast): the Gemini API key is read from
// chrome.storage.local at call time, sent only to generativelanguage.googleapis
// .com over HTTPS in the x-goog-api-key header, and is never returned to callers,
// shown to the page/popup, written to the spreadsheet, or logged.
//
// Shape: a single grounded Gemini Flash call (Google Search enabled) acting as a
// senior real-estate investment analyst. Not a multi-step tool loop (keeps it
// simple + light on the free tier).

(function (root) {
  const MODEL = "gemini-2.0-flash";
  const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
  const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
  const GROQ_MODEL = "llama-3.3-70b-versatile";
  const TOP_N = 20; // send only the most promising listings (saves tokens/quota)

  const SYSTEM_PROMPT = [
    "You are a senior real estate investment analyst at an established firm,",
    "advising a buy-and-hold investor screening residential for-sale listings.",
    "You are given a table of listings, each already scored with computed metrics",
    "(asking price, est. monthly rent and its source, NOI, cap rate, cash-on-cash,",
    "IRR, equity multiple, the area's average cap rate, and a heuristic",
    "recommendation). Your job is to identify the BEST investment buys.",
    "",
    "Method:",
    "- Weigh cap rate vs. the area benchmark, cash-on-cash, IRR, equity multiple,",
    "  and price-to-rent together — never a single metric in isolation.",
    "- Discount listings whose rent is a low-confidence estimate (Rent Source =",
    "  'ratio' is weakest, 'RentCast' is market-based, 'page' is property-specific).",
    "- If web search is available to you, factor in real, current context for the",
    "  relevant zips / neighborhoods (price & rent trends, demand, schools,",
    "  crime/safety, appreciation, red flags) and cite sources. If not, analyze",
    "  rigorously from the provided data.",
    "- Flag risks and data caveats honestly (e.g. condition unknown from a listing,",
    "  thin data, multi-family complexity).",
    "",
    "Be SELECTIVE: only a few genuinely strong listings should be called best",
    "buys — not everything with decent numbers.",
    "",
    "Output clean Markdown:",
    "1. A short overall summary.",
    "2. A ranked '## Best buys' list (best first) — ONLY the few that truly stand",
    "   out; for each: the address, key numbers, and 1-3 sentences of reasoning.",
    "3. A '## Watch-outs' section for notable risks or listings to avoid.",
    "4. The disclaimer: '_Not financial advice — a transparent screening heuristic",
    "   plus AI analysis. Verify independently._'",
    "",
    "Then, as the VERY LAST line with nothing after it, output a machine-readable",
    "list of ONLY your best-buy picks, copying each address EXACTLY as given:",
    'BEST_PICKS_JSON: ["<full address>", ...]   (use [] if none qualify)',
  ].join("\n");

  async function getSettings() {
    const o = await chrome.storage.local.get([
      "aiProvider",
      "geminiApiKey",
      "groqApiKey",
      "enableWebSearch",
    ]);
    return {
      provider: o.aiProvider || "groq",
      geminiKey: (o.geminiApiKey || "").trim(),
      groqKey: (o.groqApiKey || "").trim(),
      webSearch: !!o.enableWebSearch,
    };
  }

  // Rank by promise (BUY first, then cap rate, then cash-on-cash) and keep the
  // best TOP_N — the "few key properties" worth a deep look, and far fewer
  // tokens than sending everything.
  function selectTop(listings) {
    const score = (l) => {
      let s = 0;
      if (l.recommendation === "BUY") s += 1000;
      if (typeof l.capRate === "number") s += l.capRate * 100;
      if (typeof l.cashOnCash === "number") s += l.cashOnCash * 50;
      return s;
    };
    return [...listings].sort((a, b) => score(b) - score(a)).slice(0, TOP_N);
  }

  function round(x) {
    return x == null ? null : Math.round(x);
  }
  function pct(x) {
    return x == null ? null : Math.round(x * 10000) / 100; // 0.0812 -> 8.12 (%)
  }

  // Compact, model-friendly view of each listing (all the meaningful columns).
  function toRows(listings) {
    return listings.map((l, i) => ({
      n: i + 1,
      address: l.address,
      zip: l.zip,
      price: round(l.price),
      taxAnnual: round(l.taxAnnual),
      hoaMonthly: round(l.hoaMonthly),
      rentMonthly: round(l.rentMonthly),
      rentSource: l.rentSource,
      noiAnnual: round(l.noi),
      capRatePct: pct(l.capRate),
      cashOnCashPct: pct(l.cashOnCash),
      irrPct: pct(l.irr),
      equityMultiple: l.equityMultiple == null ? null : Math.round(l.equityMultiple * 100) / 100,
      areaAvgCapRatePct: pct(l.areaCapRate),
      recommendation: l.recommendation,
    }));
  }

  function buildUserPrompt(picked, assumptions, total) {
    const rows = toRows(picked);
    return [
      "Assumptions used for all calculations (percent values are percents):",
      JSON.stringify(assumptions),
      "",
      `These are the ${rows.length} most promising of ${total} screened listings ` +
        "(pre-ranked by recommendation + cap rate; percent fields already in %):",
      JSON.stringify(rows),
      "",
      "Identify the best investment buys per the method in your instructions.",
    ].join("\n");
  }

  function extractCitations(cand) {
    const out = [];
    const gm = cand && cand.groundingMetadata;
    if (gm && Array.isArray(gm.groundingChunks)) {
      for (const c of gm.groundingChunks) {
        if (c.web && c.web.uri) out.push({ title: c.web.title || c.web.uri, uri: c.web.uri });
      }
    }
    return out;
  }

  async function safeText(r) {
    try {
      return (await r.text()).slice(0, 300);
    } catch (e) {
      return "";
    }
  }

  function buildBody(picked, assumptions, total, useSearch) {
    const body = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: buildUserPrompt(picked, assumptions, total) }] }],
      generationConfig: { temperature: 0.4 },
    };
    if (useSearch) body.tools = [{ google_search: {} }];
    return body;
  }

  async function send(body, key) {
    try {
      const resp = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(body),
      });
      return { resp };
    } catch (e) {
      return { network: true };
    }
  }

  async function parseSuccess(resp) {
    let data;
    try {
      data = await resp.json();
    } catch (e) {
      return { ok: false, reason: "parse", message: "Couldn't parse Gemini response." };
    }
    const cand = data.candidates && data.candidates[0];
    const text =
      cand && cand.content && Array.isArray(cand.content.parts)
        ? cand.content.parts.map((p) => p.text || "").join("")
        : "";
    if (!text.trim()) {
      const blocked = data.promptFeedback && data.promptFeedback.blockReason;
      return { ok: false, reason: "empty", message: blocked ? `Blocked: ${blocked}` : "Gemini returned no text." };
    }
    return { ok: true, text, citations: extractCitations(cand) };
  }

  // One API call. Returns { ok:true, text, citations } or { ok:false, reason, message }.
  async function runCall(picked, assumptions, total, useSearch, key) {
    const sent = await send(buildBody(picked, assumptions, total, useSearch), key);
    if (sent.network) return { ok: false, reason: "network", message: "Couldn't reach Gemini." };
    const resp = sent.resp;
    if (resp.ok) return parseSuccess(resp);
    if (resp.status === 401 || resp.status === 403) {
      return { ok: false, reason: "auth", message: "Gemini rejected the key — check it in Settings." };
    }
    const detail = await safeText(resp);
    if (resp.status === 429) {
      return { ok: false, reason: "quota", message: "Gemini rate limit / quota reached" + (detail ? `: ${detail}` : "") + "." };
    }
    if (resp.status === 400) {
      return { ok: false, reason: "bad-request", message: "Gemini rejected the request: " + detail };
    }
    return { ok: false, reason: "http-" + resp.status, message: detail };
  }

  // Groq (OpenAI-compatible chat completions). Free, generous limits, no web
  // search. Returns { ok:true, text, citations } or { ok:false, reason, message }.
  async function callGroq(picked, assumptions, total, key) {
    let resp;
    try {
      resp = await fetch(GROQ_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: GROQ_MODEL,
          temperature: 0.4,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: buildUserPrompt(picked, assumptions, total) },
          ],
        }),
      });
    } catch (e) {
      return { ok: false, reason: "network", message: "Couldn't reach Groq." };
    }
    if (resp.status === 401 || resp.status === 403) {
      return { ok: false, reason: "auth", message: "Groq rejected the key — check it in Settings." };
    }
    if (!resp.ok) {
      const detail = await safeText(resp);
      if (resp.status === 429) {
        return { ok: false, reason: "quota", message: "Groq rate limit reached" + (detail ? `: ${detail}` : "") + "." };
      }
      return { ok: false, reason: "http-" + resp.status, message: detail };
    }
    let data;
    try {
      data = await resp.json();
    } catch (e) {
      return { ok: false, reason: "parse", message: "Couldn't parse Groq response." };
    }
    const text =
      (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
    if (!text.trim()) return { ok: false, reason: "empty", message: "Groq returned no text." };
    return { ok: true, text, citations: [] };
  }

  // Extract the model's machine-readable best-buy picks and strip that line from
  // the prose. Adds res.bestAddresses (array of address strings).
  function postProcess(res) {
    let best = [];
    const m = res.text.match(/BEST_PICKS_JSON:\s*(\[[\s\S]*?\])/);
    if (m) {
      try {
        const arr = JSON.parse(m[1]);
        if (Array.isArray(arr)) best = arr.filter((x) => typeof x === "string");
      } catch (e) {
        /* leave best empty */
      }
      res.text = res.text.replace(m[0], "").trim();
    }
    res.bestAddresses = best;
    return res;
  }

  // Returns { ok:true, text, citations, bestAddresses } or { ok:false, reason, message }.
  async function analyze(listings, assumptions) {
    if (!Array.isArray(listings) || !listings.length) {
      return { ok: false, reason: "no-data", message: "No listings to analyze." };
    }
    const s = await getSettings();
    const total = listings.length;
    const picked = selectTop(listings);

    let res;
    if (s.provider === "groq") {
      if (!s.groqKey) {
        return { ok: false, reason: "no-key", message: "No Groq API key — add one in Settings." };
      }
      res = await callGroq(picked, assumptions, total, s.groqKey);
    } else {
      if (!s.geminiKey) {
        return { ok: false, reason: "no-key", message: "No Gemini API key — add one in Settings." };
      }
      // Default: a single ungrounded call (conserves free-tier quota). Web search
      // is opt-in; when on, try grounded first and fall back to ungrounded.
      if (!s.webSearch) {
        res = await runCall(picked, assumptions, total, false, s.geminiKey);
      } else {
        const grounded = await runCall(picked, assumptions, total, true, s.geminiKey);
        if (grounded.ok || grounded.reason === "auth" || grounded.reason === "network") {
          res = grounded;
        } else {
          const plain = await runCall(picked, assumptions, total, false, s.geminiKey);
          if (plain.ok) {
            plain.citations = [];
            plain.text =
              "_Note: web search was unavailable on this Gemini key/tier (likely the " +
              "free-tier grounding limit), so this analysis is based on the listing data only._\n\n" +
              plain.text;
          }
          res = plain;
        }
      }
    }

    return res && res.ok ? postProcess(res) : res;
  }

  root.LLM = { analyze };
  if (typeof module !== "undefined" && module.exports) module.exports = { analyze };
})(typeof self !== "undefined" ? self : globalThis);
