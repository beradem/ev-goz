// Shared assumptions schema + defaults (PRD §6).
//
// Single source of truth for the Settings form and the calc pipeline. Stored in
// chrome.storage.sync. Percent fields are entered/stored as percent numbers
// (e.g. 25 means 25%); calc.js converts to fractions where needed.
//
// Loaded as a classic script (browser) and via require() (Node tests), so it
// attaches to globalThis and exports for CommonJS.

(function (root) {
  // group is purely for laying out the options form.
  const ASSUMPTION_DEFS = [
    // Financing
    { key: "downPaymentPct", label: "Down payment", unit: "%", default: 25, group: "Financing" },
    { key: "interestRatePct", label: "Mortgage rate", unit: "%", default: 7.0, group: "Financing" },
    { key: "loanTermYears", label: "Loan term", unit: "yrs", default: 30, group: "Financing" },
    { key: "closingCostsPct", label: "Closing costs", unit: "%", default: 3, group: "Financing" },

    // Operating
    { key: "vacancyPct", label: "Vacancy", unit: "%", default: 7, group: "Operating" },
    { key: "maintenancePct", label: "Maintenance (% of gross rent)", unit: "%", default: 5, group: "Operating" },
    { key: "managementPct", label: "Management (% of gross rent)", unit: "%", default: 8, group: "Operating" },
    { key: "insurancePct", label: "Insurance (% of price/yr)", unit: "%", default: 0.5, group: "Operating" },
    { key: "propertyTaxRatePct", label: "Property tax fallback", unit: "%", default: 1.1, group: "Operating" },
    { key: "otherOpexAnnual", label: "Other operating expense", unit: "$", default: 0, group: "Operating" },

    // Growth & exit (used from M2)
    { key: "appreciationPct", label: "Appreciation", unit: "%", default: 3, group: "Growth & exit" },
    { key: "rentGrowthPct", label: "Rent growth", unit: "%", default: 2, group: "Growth & exit" },
    { key: "expenseGrowthPct", label: "Expense growth", unit: "%", default: 2, group: "Growth & exit" },
    { key: "sellingCostsPct", label: "Selling costs", unit: "%", default: 6, group: "Growth & exit" },
    { key: "holdPeriodYears", label: "Hold period", unit: "yrs", default: 5, group: "Growth & exit" },

    // Benchmark / fallbacks (used from M3)
    { key: "rentToPriceMonthlyPct", label: "Rent fallback (% of price/mo)", unit: "%", default: 0.7, group: "Benchmark" },
    { key: "capRateMarginPct", label: "Cap-rate margin to beat for BUY", unit: "%", default: 0, group: "Benchmark" },
  ];

  function defaults() {
    const out = {};
    for (const d of ASSUMPTION_DEFS) out[d.key] = d.default;
    return out;
  }

  // The RentCast key is a credential, not a numeric assumption: kept separate so
  // it never lands in the Assumptions sheet dump. Used from M3.
  const SECRET_KEYS = { rentcastApiKey: "" };

  const Assumptions = { ASSUMPTION_DEFS, defaults, SECRET_KEYS };

  root.Assumptions = Assumptions;
  if (typeof module !== "undefined" && module.exports) module.exports = Assumptions;
})(typeof globalThis !== "undefined" ? globalThis : this);
