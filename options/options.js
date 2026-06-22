// Settings page. Renders the assumptions form from the shared schema, loads
// current values from chrome.storage.sync, and saves edits back. The RentCast
// key lives in storage too and is never written to code.

const statusEl = document.getElementById("status");
const groupsEl = document.getElementById("groups");
const keyEl = document.getElementById("rentcastApiKey");
const geminiEl = document.getElementById("geminiApiKey");
const groqEl = document.getElementById("groqApiKey");
const providerEl = document.getElementById("aiProvider");
const webSearchEl = document.getElementById("enableWebSearch");

// Build the grouped form from ASSUMPTION_DEFS.
function renderForm() {
  const groups = {};
  for (const d of Assumptions.ASSUMPTION_DEFS) {
    (groups[d.group] = groups[d.group] || []).push(d);
  }
  for (const [group, defs] of Object.entries(groups)) {
    const fs = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = group;
    fs.appendChild(legend);

    const grid = document.createElement("div");
    grid.className = "grid";
    for (const d of defs) {
      const label = document.createElement("label");
      label.className = "field";

      const span = document.createElement("span");
      span.textContent = d.label;

      const input = document.createElement("input");
      input.type = "number";
      input.step = "any";
      input.id = d.key;
      input.dataset.key = d.key;

      const unit = document.createElement("span");
      unit.className = "unit";
      unit.textContent = d.unit || "";

      label.append(span, input, unit);
      grid.appendChild(label);
    }
    fs.appendChild(grid);
    groupsEl.appendChild(fs);
  }
}

function fillValues(values) {
  for (const d of Assumptions.ASSUMPTION_DEFS) {
    const el = document.getElementById(d.key);
    if (el) el.value = values[d.key];
  }
}

async function load() {
  const defs = Assumptions.defaults();
  // Assumptions sync across devices; the API key stays device-local (a secret
  // we deliberately keep out of cloud sync).
  const stored = await chrome.storage.sync.get(Object.keys(defs));
  const secret = await chrome.storage.local.get([
    "rentcastApiKey",
    "geminiApiKey",
    "groqApiKey",
    "aiProvider",
    "enableWebSearch",
  ]);
  fillValues({ ...defs, ...stored });
  keyEl.value = secret.rentcastApiKey || "";
  geminiEl.value = secret.geminiApiKey || "";
  groqEl.value = secret.groqApiKey || "";
  providerEl.value = secret.aiProvider || "groq";
  webSearchEl.checked = !!secret.enableWebSearch;
}

async function save(e) {
  e.preventDefault();
  const out = {};
  for (const d of Assumptions.ASSUMPTION_DEFS) {
    const raw = document.getElementById(d.key).value;
    const n = parseFloat(raw);
    out[d.key] = isNaN(n) ? d.default : n;
  }
  await chrome.storage.sync.set(out);
  await chrome.storage.local.set({
    rentcastApiKey: keyEl.value.trim(),
    geminiApiKey: geminiEl.value.trim(),
    groqApiKey: groqEl.value.trim(),
    aiProvider: providerEl.value,
    enableWebSearch: webSearchEl.checked,
  });
  flash("Saved.");
}

async function reset() {
  fillValues(Assumptions.defaults());
  flash("Defaults restored — click Save to keep them.");
}

function flash(msg) {
  statusEl.textContent = msg;
  setTimeout(() => (statusEl.textContent = ""), 2500);
}

renderForm();
load();
document.getElementById("settings").addEventListener("submit", save);
document.getElementById("reset").addEventListener("click", reset);
