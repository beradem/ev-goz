// Workbook export (PRD §9). Loaded as a classic script in the popup; depends on
// the vendored SheetJS global `XLSX` and the global `Assumptions` schema.
//
// M1 emits the columns we can compute now (through Cash-on-Cash) plus the
// Assumptions sheet. IRR / Equity Multiple (M2) and Area Cap Rate /
// Recommendation (M3) get appended as those milestones land. Conditional
// formatting is M5.

const CURRENCY_FMT = "$#,##0";
const PCT_FMT = "0.00%";
const MULTIPLE_FMT = '0.00"×"';

// Conditional-formatting styles for the Recommendation column.
const STYLE_BEST = {
  fill: { patternType: "solid", fgColor: { rgb: "548235" } }, // deep green
  font: { color: { rgb: "FFFFFF" }, bold: true },
  alignment: { horizontal: "center" },
};
const STYLE_POSITIVE = {
  fill: { patternType: "solid", fgColor: { rgb: "C6EFCE" } }, // light green
  font: { color: { rgb: "006100" } },
  alignment: { horizontal: "center" },
};
const STYLE_NEGATIVE = {
  fill: { patternType: "solid", fgColor: { rgb: "FFC7CE" } }, // red
  font: { color: { rgb: "9C0006" } },
  alignment: { horizontal: "center" },
};
const STYLE_NEUTRAL = {
  fill: { patternType: "solid", fgColor: { rgb: "FFEB9C" } }, // amber
  font: { color: { rgb: "9C6500" } },
  alignment: { horizontal: "center" },
};
const STYLE_HEADER = {
  font: { bold: true },
  alignment: { horizontal: "center", vertical: "center", wrapText: true },
};
const STYLE_LINK = { font: { color: { rgb: "0563C1" }, underline: true } };
const STYLE_TITLE = { font: { bold: true, sz: 14 } };
const STYLE_WRAP = { alignment: { vertical: "top", wrapText: true } };

// column key -> reader from an analyzed row, plus number format. Null/undefined
// numeric metrics render as "n/a".
const LISTING_COLUMNS = [
  { header: "Address", get: (r) => r.address || "", fmt: null },
  { header: "Zip", get: (r) => r.zip || "", fmt: null },
  { header: "Asking Price", get: (r) => r.price, fmt: CURRENCY_FMT },
  { header: "Property Tax (annual)", get: (r) => r.taxAnnual, fmt: CURRENCY_FMT },
  { header: "HOA (monthly)", get: (r) => r.hoaMonthly, fmt: CURRENCY_FMT },
  { header: "Est. Monthly Rent", get: (r) => r.rentMonthly, fmt: CURRENCY_FMT },
  { header: "Rent Source", get: (r) => r.rentSource || "", fmt: null },
  { header: "NOI (annual)", get: (r) => r.noi, fmt: CURRENCY_FMT },
  { header: "Cap Rate", get: (r) => r.capRate, fmt: PCT_FMT },
  { header: "Cash-on-Cash", get: (r) => r.cashOnCash, fmt: PCT_FMT },
  { header: "IRR", get: (r) => (r.irr == null ? "n/a" : r.irr), fmt: PCT_FMT },
  { header: "Equity Multiple", get: (r) => (r.equityMultiple == null ? "n/a" : r.equityMultiple), fmt: MULTIPLE_FMT },
  { header: "Area Avg Cap Rate", get: (r) => (r.areaCapRate == null ? "n/a" : r.areaCapRate), fmt: PCT_FMT },
  { header: "Recommendation", get: (r) => r.recommendation || "INSUFFICIENT DATA", fmt: null },
];

function todayStr() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

const LISTING_COL_WIDTHS = [
  { wch: 34 }, { wch: 7 }, { wch: 13 }, { wch: 16 }, { wch: 13 },
  { wch: 15 }, { wch: 11 }, { wch: 13 }, { wch: 10 }, { wch: 13 },
  { wch: 9 }, { wch: 14 }, { wch: 16 }, { wch: 18 },
];
const REC_COL = LISTING_COLUMNS.findIndex((c) => c.header === "Recommendation");

function recStyle(v) {
  return v === "best possible"
    ? STYLE_BEST
    : v === "positive"
    ? STYLE_POSITIVE
    : v === "negative"
    ? STYLE_NEGATIVE
    : STYLE_NEUTRAL;
}

// Append the 14-column header + one row per listing to `aoa`; return the 0-based
// header-row index so the table can be styled after the sheet is created.
function pushListingTable(aoa, rows) {
  const headerR = aoa.length;
  aoa.push(LISTING_COLUMNS.map((c) => c.header));
  for (const row of rows) {
    aoa.push(
      LISTING_COLUMNS.map((c) => {
        const v = c.get(row);
        return v == null ? "" : v;
      })
    );
  }
  return headerR;
}

// Number formats, bold header, recommendation colors, and address hyperlinks for
// a listing table whose header sits at row `headerR`.
function styleListingTable(ws, headerR, rows) {
  for (let ci = 0; ci < LISTING_COLUMNS.length; ci++) {
    const h = ws[XLSX.utils.encode_cell({ r: headerR, c: ci })];
    if (h) h.s = STYLE_HEADER;
  }
  for (let i = 0; i < rows.length; i++) {
    const r = headerR + 1 + i;
    for (let ci = 0; ci < LISTING_COLUMNS.length; ci++) {
      const fmt = LISTING_COLUMNS[ci].fmt;
      const cell = ws[XLSX.utils.encode_cell({ r, c: ci })];
      if (cell && fmt && typeof cell.v === "number") cell.z = fmt;
    }
    if (REC_COL >= 0) {
      const rc = ws[XLSX.utils.encode_cell({ r, c: REC_COL })];
      if (rc) rc.s = recStyle(String(rc.v || ""));
    }
    const url = rows[i] && rows[i].url;
    const addr = ws[XLSX.utils.encode_cell({ r, c: 0 })];
    if (url && addr) {
      addr.l = { Target: url, Tooltip: "Open listing" };
      addr.s = STYLE_LINK;
    }
  }
}

function buildListingsSheet(analyzedRows) {
  const aoa = [];
  const headerR = pushListingTable(aoa, analyzedRows);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  styleListingTable(ws, headerR, analyzedRows);
  ws["!cols"] = LISTING_COL_WIDTHS;
  return ws;
}

function buildAssumptionsSheet(assumptions) {
  const aoa = [["Setting", "Value", ""]];
  for (const d of Assumptions.ASSUMPTION_DEFS) {
    const v = assumptions[d.key];
    aoa.push([d.label, v == null ? "" : v, d.unit || ""]);
  }
  aoa.push([]);
  aoa.push(["Run date", todayStr(), ""]);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = [{ wch: 34 }, { wch: 12 }, { wch: 6 }];
  return ws;
}

// Strip light Markdown so the analysis reads cleanly in a spreadsheet cell.
function mdToPlain(md) {
  return String(md || "")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/_(.+?)_/g, "$1")
    .replace(/\[(.+?)\]\((https?:\/\/[^)]+)\)/g, "$1 ($2)");
}

// Overview text at the top, then a full-metrics table of the AI's best picks.
function buildAiSheet(ai, bestRows) {
  const aoa = [["AI Buy Analysis"], [""]];
  const paragraphs = mdToPlain(ai.text || "")
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\n/g, " ").trim())
    .filter(Boolean);
  for (const p of paragraphs) aoa.push([p]);
  if (Array.isArray(ai.citations) && ai.citations.length) {
    aoa.push([""], ["Sources"]);
    for (const c of ai.citations) aoa.push([`${c.title} — ${c.uri}`]);
  }

  aoa.push([""], ["Top picks — full metrics"]);
  const overviewEnd = aoa.length; // rows before the table (for wrap styling)
  let headerR = -1;
  if (bestRows && bestRows.length) {
    headerR = pushListingTable(aoa, bestRows);
  } else {
    aoa.push(["(The AI did not flag any standout best buys in this set.)"]);
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  if (ws["A1"]) ws["A1"].s = STYLE_TITLE;
  for (let r = 2; r < overviewEnd; r++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c: 0 })];
    if (cell && cell.v != null) cell.s = STYLE_WRAP;
  }
  if (headerR >= 0) styleListingTable(ws, headerR, bestRows);
  // Wide first column for the overview text; remaining columns sized for the table.
  ws["!cols"] = [{ wch: 60 }, ...LISTING_COL_WIDTHS.slice(1)];
  return ws;
}

function buildWorkbook(analyzedRows, assumptions, ai) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, buildListingsSheet(analyzedRows), "Listings");
  if (ai && ai.ok && ai.text) {
    const bestRows = analyzedRows.filter((r) => r.recommendation === "best possible");
    XLSX.utils.book_append_sheet(wb, buildAiSheet(ai, bestRows), "AI Analysis");
  }
  XLSX.utils.book_append_sheet(wb, buildAssumptionsSheet(assumptions), "Assumptions");
  return wb;
}

// Build + trigger the .xlsx download. `ai` is optional ({ ok, text, citations }).
function downloadListingsXlsx(site, analyzedRows, assumptions, ai) {
  const wb = buildWorkbook(analyzedRows, assumptions, ai);
  XLSX.writeFile(wb, `evgoz-${site}-${todayStr()}.xlsx`);
}
