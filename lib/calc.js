// Pure calculation engine (PRD §7). No DOM, no network, no chrome APIs — so it
// runs identically in the popup and under `node --test`.
//
// Convention: percent assumptions are plain percent numbers (25 = 25%); this
// module converts to fractions internally. Dollar fields (price, taxAnnual,
// hoaMonthly, otherOpexAnnual) are absolute. Any unknown/invalid input yields
// null metrics rather than NaN/throw.
//
// Scope: rent/tax resolution, year-1 operating numbers, NOI, cap rate,
// financing, cash-on-cash (M1); multi-year projection, IRR, equity multiple
// (M2). Area benchmark / recommendation (M3) lives in rentcast.js + the
// pipeline, not here.

(function (root) {
  // Resolve the per-listing inputs the math needs, applying the fallback chains
  // from PRD §5. `areaRent` (RentCast) is wired in M3; pass null until then.
  function resolveInputs(listing, a, areaRent) {
    const price = num(listing.price);

    let rentMonthly = null;
    let rentSource = null;
    if (num(listing.rentEstimate) > 0) {
      rentMonthly = num(listing.rentEstimate);
      rentSource = "page";
    } else if (num(areaRent) > 0) {
      rentMonthly = num(areaRent);
      rentSource = "RentCast";
    } else if (price != null) {
      rentMonthly = price * frac(a.rentToPriceMonthlyPct);
      rentSource = "ratio";
    }

    const taxAnnual =
      listing.taxAnnual != null
        ? num(listing.taxAnnual)
        : price != null
        ? price * frac(a.propertyTaxRatePct)
        : null;

    const hoaMonthly = listing.hoaMonthly != null ? num(listing.hoaMonthly) : 0;

    return { price, rentMonthly, rentSource, taxAnnual, hoaMonthly };
  }

  // Year-1 operating numbers + NOI + cap rate (cash purchase; mortgage excluded
  // per PRD §7).
  function operating(price, rentMonthly, taxAnnual, hoaMonthly, a) {
    const gsr = rentMonthly * 12;
    const egi = gsr * (1 - frac(a.vacancyPct));
    const opex =
      taxAnnual +
      frac(a.insurancePct) * price +
      hoaMonthly * 12 +
      gsr * frac(a.maintenancePct) +
      gsr * frac(a.managementPct) +
      num(a.otherOpexAnnual);
    const noi = egi - opex;
    return { gsr, egi, opex, noi, capRate: noi / price };
  }

  // Monthly principal + interest. r = monthly rate, n = total months.
  function monthlyPayment(loan, interestRatePct, loanTermYears) {
    if (!(loan > 0)) return 0;
    const r = num(interestRatePct) / 100 / 12;
    const n = num(loanTermYears) * 12;
    if (r > 0) return (loan * r) / (1 - Math.pow(1 + r, -n));
    return loan / n;
  }

  function financing(price, a) {
    const loan = price * (1 - frac(a.downPaymentPct));
    const cashInvested = price * frac(a.downPaymentPct) + price * frac(a.closingCostsPct);
    const monthlyPI = monthlyPayment(loan, a.interestRatePct, a.loanTermYears);
    return { loan, cashInvested, monthlyPI, ads: monthlyPI * 12 };
  }

  // Remaining loan balance after `holdYears` of payments on a fully amortizing
  // loan (PRD §7). p = payments made.
  function loanBalanceAfter(loan, interestRatePct, loanTermYears, holdYears) {
    if (!(loan > 0)) return 0;
    const r = num(interestRatePct) / 100 / 12;
    const n = num(loanTermYears) * 12;
    const p = num(holdYears) * 12;
    if (p >= n) return 0;
    if (r > 0) {
      return (loan * (Math.pow(1 + r, n) - Math.pow(1 + r, p))) / (Math.pow(1 + r, n) - 1);
    }
    return loan * (1 - p / n);
  }

  function npv(rate, cashflows) {
    let s = 0;
    for (let t = 0; t < cashflows.length; t++) s += cashflows[t] / Math.pow(1 + rate, t);
    return s;
  }

  // IRR by bisection over [-99.99%, 1000%]. Returns null if no sign change in
  // that bracket (PRD §7: output "n/a").
  function irr(cashflows) {
    let lo = -0.9999;
    let hi = 10;
    let flo = npv(lo, cashflows);
    let fhi = npv(hi, cashflows);
    if (isNaN(flo) || isNaN(fhi)) return null;
    if (flo === 0) return lo;
    if (fhi === 0) return hi;
    if (flo * fhi > 0) return null; // no sign change → no IRR in bracket
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      const fm = npv(mid, cashflows);
      if (Math.abs(fm) < 1e-7) return mid;
      if (flo * fm < 0) {
        hi = mid;
        fhi = fm;
      } else {
        lo = mid;
        flo = fm;
      }
    }
    return (lo + hi) / 2;
  }

  // Multi-year projection -> cash-flow vector, exit numbers, IRR, equity
  // multiple (PRD §7). egi/opex/ads/loan/cashInvested are the year-1 results.
  function project(price, loan, cashInvested, egi, opex, ads, a) {
    const H = num(a.holdPeriodYears);
    const rg = frac(a.rentGrowthPct);
    const eg = frac(a.expenseGrowthPct);

    const cfYears = [];
    for (let t = 1; t <= H; t++) {
      const egiT = egi * Math.pow(1 + rg, t - 1);
      const opexT = opex * Math.pow(1 + eg, t - 1);
      cfYears.push(egiT - opexT - ads);
    }

    const salePrice = price * Math.pow(1 + frac(a.appreciationPct), H);
    const sellingCosts = salePrice * frac(a.sellingCostsPct);
    const loanBalance = loanBalanceAfter(loan, a.interestRatePct, a.loanTermYears, H);
    const netSale = salePrice - sellingCosts - loanBalance;

    // CF[0] = -cashInvested ; CF[H] adds the net sale proceeds.
    const cashflows = [-cashInvested];
    for (let i = 0; i < cfYears.length; i++) {
      cashflows.push(i === cfYears.length - 1 ? cfYears[i] + netSale : cfYears[i]);
    }

    // Guardrail (PRD §7): avoid divide-by-zero when nothing is invested.
    const denom =
      cashInvested === 0 ? price * frac(a.closingCostsPct) + price : cashInvested;
    const sumCf = cfYears.reduce((s, x) => s + x, 0);
    const equityMultiple = denom > 0 ? (sumCf + netSale) / denom : null;

    return {
      salePrice,
      sellingCosts,
      loanBalance,
      netSale,
      cashflows,
      irr: irr(cashflows),
      equityMultiple,
    };
  }

  // Area benchmark cap rate for a zip (PRD §8). Same assumptions as a listing,
  // but tax always uses the fallback rate (area data has no per-property tax).
  function areaCapRate(areaPrice, areaRent, a) {
    if (!(num(areaPrice) > 0) || !(num(areaRent) > 0)) return null;
    const gsr = areaRent * 12;
    const egi = gsr * (1 - frac(a.vacancyPct));
    const opex =
      areaPrice * frac(a.propertyTaxRatePct) +
      areaPrice * frac(a.insurancePct) +
      gsr * (frac(a.maintenancePct) + frac(a.managementPct));
    return (egi - opex) / areaPrice;
  }

  // BUY iff listing cap rate beats the area by more than the margin (PRD §8).
  function recommend(capRate, areaCap, a) {
    if (capRate == null || areaCap == null) return "INSUFFICIENT DATA";
    return capRate > areaCap + frac(a.capRateMarginPct) ? "BUY" : "DON'T BUY";
  }

  // Per-listing label from the return rates: "positive" if every available rate
  // (cap rate, cash-on-cash, IRR) is > 0 and the equity multiple (if known) > 1;
  // "negative" otherwise; "INSUFFICIENT DATA" if no rates could be computed.
  // The AI agent upgrades its best picks to "best possible" downstream.
  function classify(m) {
    const rates = [m.capRate, m.cashOnCash, m.irr].filter(
      (x) => typeof x === "number" && !isNaN(x)
    );
    if (!rates.length) return "INSUFFICIENT DATA";
    const allPositive = rates.every((x) => x > 0);
    const emOk = m.equityMultiple == null || m.equityMultiple > 1;
    return allPositive && emOk ? "positive" : "negative";
  }

  // Full analysis for one listing: year-1 metrics + multi-year returns.
  function analyze(listing, a, areaRent) {
    const inp = resolveInputs(listing, a, areaRent);
    const blank = {
      ...inp,
      gsr: null, egi: null, opex: null, noi: null, capRate: null,
      loan: null, cashInvested: null, monthlyPI: null, ads: null,
      cf1: null, cashOnCash: null,
      salePrice: null, sellingCosts: null, loanBalance: null, netSale: null,
      irr: null, equityMultiple: null,
    };
    if (!(inp.price > 0) || inp.rentMonthly == null || inp.taxAnnual == null) {
      return blank;
    }

    const op = operating(inp.price, inp.rentMonthly, inp.taxAnnual, inp.hoaMonthly, a);
    const fin = financing(inp.price, a);
    const cf1 = op.noi - fin.ads;

    // Guardrail (PRD §7): avoid divide-by-zero when nothing is invested.
    const cocDenom =
      fin.cashInvested === 0
        ? inp.price * frac(a.closingCostsPct) + inp.price
        : fin.cashInvested;
    const cashOnCash = cocDenom > 0 ? cf1 / cocDenom : null;

    const proj = project(inp.price, fin.loan, fin.cashInvested, op.egi, op.opex, fin.ads, a);

    return { ...inp, ...op, ...fin, cf1, cashOnCash, ...proj };
  }

  // --- helpers --------------------------------------------------------------
  function num(v) {
    if (v == null || v === "") return null;
    const n = typeof v === "number" ? v : parseFloat(v);
    return isNaN(n) ? null : n;
  }
  function frac(pct) {
    const n = num(pct);
    return n == null ? 0 : n / 100;
  }

  const Calc = {
    resolveInputs, operating, monthlyPayment, financing,
    loanBalanceAfter, npv, irr, project, analyze,
    areaCapRate, recommend, classify,
  };
  root.Calc = Calc;
  if (typeof module !== "undefined" && module.exports) module.exports = Calc;
})(typeof globalThis !== "undefined" ? globalThis : this);
