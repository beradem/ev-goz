// Unit tests for the pure calc engine. Run: `node --test` from the repo root.
//
// Reference case is hand-computed below so the assertions double as the
// "reference spreadsheet" the PRD acceptance criteria call for.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const Calc = require("../lib/calc.js");
const Assumptions = require("../lib/assumptions.js");
const RentCast = require("../lib/rentcast.js");

const A = Assumptions.defaults(); // 25/7/30/3, 7/5/8/0.5/1.1, etc.

function approx(actual, expected, tol, msg) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg}: expected ~${expected}, got ${actual} (tol ${tol})`
  );
}

// Reference listing: price 200k, page rent 2000/mo, tax 2200/yr, no HOA.
//   GSR = 24000 ; EGI = 24000*0.93 = 22320
//   OpEx = 2200 + 0.005*200000(=1000) + 0 + 24000*0.05(=1200)
//          + 24000*0.08(=1920) + 0 = 6320
//   NOI = 22320 - 6320 = 16000 ; capRate = 16000/200000 = 0.08
//   loan = 150000 ; cashInvested = 50000 + 6000 = 56000
//   monthlyPI(150k, 7%, 30y) ≈ 997.95 ; ADS ≈ 11975.4
//   CF1 = 16000 - 11975.4 = 4024.6 ; CoC = 4024.6/56000 ≈ 0.07187
const refListing = { price: 200000, rentEstimate: 2000, taxAnnual: 2200, hoaMonthly: 0 };

test("operating numbers + cap rate match reference", () => {
  const r = Calc.analyze(refListing, A);
  assert.equal(r.gsr, 24000);
  approx(r.egi, 22320, 1e-6, "EGI");
  approx(r.opex, 6320, 1e-6, "OpEx");
  approx(r.noi, 16000, 1e-6, "NOI");
  approx(r.capRate, 0.08, 1e-9, "cap rate");
});

test("financing + cash-on-cash match reference", () => {
  const r = Calc.analyze(refListing, A);
  assert.equal(r.loan, 150000);
  assert.equal(r.cashInvested, 56000);
  approx(r.monthlyPI, 997.95, 0.5, "monthly P&I");
  approx(r.cashOnCash, 0.07187, 0.0005, "cash-on-cash");
});

test("rent source = page when listing has a rent estimate", () => {
  const r = Calc.analyze(refListing, A);
  assert.equal(r.rentSource, "page");
  assert.equal(r.rentMonthly, 2000);
});

test("rent falls back to price ratio when no estimate", () => {
  const r = Calc.analyze({ price: 200000, rentEstimate: null }, A);
  assert.equal(r.rentSource, "ratio");
  approx(r.rentMonthly, 1400, 1e-6, "ratio rent"); // 200000 * 0.7%
});

test("rent uses RentCast area rent before ratio when provided", () => {
  const r = Calc.analyze({ price: 200000, rentEstimate: null }, A, 1750);
  assert.equal(r.rentSource, "RentCast");
  assert.equal(r.rentMonthly, 1750);
});

test("tax falls back to propertyTaxRatePct when not shown", () => {
  const r = Calc.analyze({ price: 200000, rentEstimate: 2000, taxAnnual: null }, A);
  approx(r.taxAnnual, 2200, 1e-6, "tax fallback"); // 200000 * 1.1%
});

test("interest-rate 0 uses straight-line amortization", () => {
  const pi = Calc.monthlyPayment(150000, 0, 30);
  approx(pi, 150000 / 360, 1e-9, "zero-rate P&I");
});

test("invalid price yields null metrics, not NaN", () => {
  const r = Calc.analyze({ price: null, rentEstimate: 1000 }, A);
  assert.equal(r.capRate, null);
  assert.equal(r.noi, null);
  assert.equal(r.cashOnCash, null);
});

test("changing an assumption changes the output (acceptance)", () => {
  const base = Calc.analyze(refListing, A);
  const higher = Calc.analyze(refListing, { ...A, vacancyPct: 20 });
  assert.ok(higher.noi < base.noi, "higher vacancy should lower NOI");
});

// --- M2: multi-year returns -------------------------------------------------

test("equity multiple + IRR match reference (5yr hold, defaults)", () => {
  const r = Calc.analyze(refListing, A);
  // sale 231,855 ; loan balance after 60 pmts ~141,197 ; netSale ~76,746
  approx(r.netSale, 76746, 1, "net sale");
  approx(r.equityMultiple, 1.7881, 0.001, "equity multiple");
  approx(r.irr, 0.13825, 0.0005, "IRR");
});

test("IRR is self-consistent: NPV at the solved rate is ~0", () => {
  const r = Calc.analyze(refListing, A);
  approx(Calc.npv(r.irr, r.cashflows), 0, 1e-4, "NPV at IRR");
});

test("IRR returns null when there is no sign change", () => {
  assert.equal(Calc.irr([1, 2, 3]), null); // all inflows
  assert.equal(Calc.irr([-1, -2, -3]), null); // all outflows
});

test("loan balance is 0 once hold exceeds the loan term", () => {
  assert.equal(Calc.loanBalanceAfter(150000, 7, 30, 30), 0);
  assert.equal(Calc.loanBalanceAfter(150000, 7, 30, 35), 0);
});

test("zero-rate loan balance amortizes straight-line", () => {
  // 10yr into a 0% 30yr loan -> 2/3 of principal remains.
  approx(Calc.loanBalanceAfter(150000, 0, 30, 10), 150000 * (2 / 3), 1e-6, "0% balance");
});

test("higher appreciation raises equity multiple and IRR", () => {
  const base = Calc.analyze(refListing, A);
  const up = Calc.analyze(refListing, { ...A, appreciationPct: 6 });
  assert.ok(up.equityMultiple > base.equityMultiple, "equity multiple up");
  assert.ok(up.irr > base.irr, "IRR up");
});

test("invalid price yields null returns metrics, not NaN", () => {
  const r = Calc.analyze({ price: null, rentEstimate: 1000 }, A);
  assert.equal(r.irr, null);
  assert.equal(r.equityMultiple, null);
  assert.equal(r.netSale, null);
});

// --- M3: area benchmark + recommendation ------------------------------------

test("area cap rate matches reference", () => {
  // areaPrice 250k, areaRent 1800 -> GSR 21600, EGI 20088,
  // OpEx = 2750(tax) + 1250(ins) + 2808(maint+mgmt) = 6808, NOI 13280.
  const ac = Calc.areaCapRate(250000, 1800, A);
  approx(ac, 13280 / 250000, 1e-9, "area cap rate");
});

test("area cap rate is null on missing data", () => {
  assert.equal(Calc.areaCapRate(null, 1800, A), null);
  assert.equal(Calc.areaCapRate(250000, 0, A), null);
});

test("recommendation: BUY only when cap beats area + margin", () => {
  assert.equal(Calc.recommend(0.06, 0.0531, A), "BUY");
  assert.equal(Calc.recommend(0.05, 0.0531, A), "DON'T BUY");
  // 1% margin pushes a marginal listing to DON'T BUY.
  assert.equal(Calc.recommend(0.06, 0.0531, { ...A, capRateMarginPct: 1 }), "DON'T BUY");
});

test("recommendation: INSUFFICIENT DATA when either cap rate is null", () => {
  assert.equal(Calc.recommend(null, 0.05, A), "INSUFFICIENT DATA");
  assert.equal(Calc.recommend(0.06, null, A), "INSUFFICIENT DATA");
});

test("classify: positive when all rates > 0 and equity multiple > 1", () => {
  assert.equal(
    Calc.classify({ capRate: 0.07, cashOnCash: 0.05, irr: 0.12, equityMultiple: 1.8 }),
    "positive"
  );
});

test("classify: negative when any rate is <= 0", () => {
  assert.equal(
    Calc.classify({ capRate: 0.05, cashOnCash: -0.03, irr: 0.04, equityMultiple: 1.2 }),
    "negative"
  );
  assert.equal(
    Calc.classify({ capRate: 0.05, cashOnCash: 0.02, irr: 0.06, equityMultiple: 0.8 }),
    "negative"
  );
});

test("classify: INSUFFICIENT DATA when no rates are computable", () => {
  assert.equal(Calc.classify({ capRate: null, cashOnCash: null, irr: null }), "INSUFFICIENT DATA");
});

test("classify: null IRR is ignored, not treated as negative", () => {
  assert.equal(
    Calc.classify({ capRate: 0.06, cashOnCash: 0.04, irr: null, equityMultiple: 1.5 }),
    "positive"
  );
});

test("RentCast normalize extracts area price, rent, and per-bedroom rent", () => {
  const m = RentCast.normalize({
    saleData: { medianPrice: 300000, averagePrice: 320000 },
    rentalData: {
      averageRent: 1900,
      dataByBedrooms: [
        { bedrooms: 2, averageRent: 1600 },
        { bedrooms: 3, averageRent: 2100 },
      ],
    },
  });
  assert.equal(m.areaPrice, 300000); // median preferred
  assert.equal(m.areaRent, 1900);
  assert.equal(m.rentByBeds[3], 2100);
});

test("RentCast normalize returns null when there is no usable data", () => {
  assert.equal(RentCast.normalize({}), null);
  assert.equal(RentCast.normalize({ saleData: {}, rentalData: {} }), null);
});
