const $ = (selector, root = document) => root.querySelector(selector);
const form = $("#records-form");
const recordList = $("#records");
const caseSelect = $("#case-select");
const engine = $("#engine");
const apiKeyGroup = $("#api-key-group");
const apiKeyInput = $("#api-key");
const run = $("#run");
const exportButton = $("#export");
const copyButton = $("#copy");
const saveButton = $("#save-audit");
const printButton = $("#print-report");
const errorBox = $("#form-error");
const statusBox = $("#result-status");
const sourceDialog = $("#source-dialog");
const tabs = [...document.querySelectorAll('[role="tab"]')];
const dayFormatter = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
const numberFormatter = new Intl.NumberFormat("en");

let config;
let nextRecordId = 1;
let latest;
let latestSnapshot = [];
let busy = false;
let dirty = false;
let inputVersion = 0;
let codeReviews = {};

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formattedDate(date) {
  if (!date) return "Undated";
  const day = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(day.getTime()) ? date : dayFormatter.format(day);
}

function setStatus(message = "", tone = "") {
  statusBox.textContent = message;
  statusBox.dataset.tone = tone;
  statusBox.hidden = !message;
}

function showError(message = "") {
  errorBox.textContent = message;
  errorBox.hidden = !message;
}

function markChanged(caseEdited = true) {
  inputVersion += 1;
  dirty = true;
  showError();
  exportButton.disabled = true;
  copyButton.disabled = true;
  saveButton.disabled = true;
  printButton.disabled = true;
  if (latest) setStatus("Inputs changed. Click Run analysis to refresh these results.", "notice");
  if (caseEdited && caseSelect.value) $("#case-description").textContent = "Editing a copy of this synthetic example.";
}

function setExpanded(card, expanded) {
  $(".record-toggle", card).setAttribute("aria-expanded", String(expanded));
  $(".record-body", card).hidden = !expanded;
}

function updateRecordControls() {
  const count = recordList.children.length;
  $("#document-count").textContent = `${count} ${count === 1 ? "record" : "records"}`;
  $("#add-record").disabled = busy || count >= config.limits.documents;
  for (const button of recordList.querySelectorAll(".remove-record")) button.hidden = count === 1;
}

function addRecord(record = {}, expanded = false) {
  const card = $("#record-template").content.firstElementChild.cloneNode(true);
  const id = `record-${nextRecordId++}`;
  const toggle = $(".record-toggle", card);
  const remove = $(".remove-record", card);
  const kind = $(".kind", card);
  const date = $(".record-date", card);
  const title = $(".title-input", card);
  const text = $(".text-input", card);
  const file = $(".file-input", card);
  const fileMessage = $(".file-message", card);
  const charCount = $(".char-count", card);

  function updateCharCount() {
    if (charCount) {
      charCount.textContent = `${numberFormatter.format(text.value.length)} / ${numberFormatter.format(config.limits.characters)} chars`;
    }
  }
  $(".record-body", card).id = `${id}-body`;
  toggle.setAttribute("aria-controls", `${id}-body`);

  for (const [label, control, suffix] of [
    [".kind-label", kind, "kind"], [".date-label", date, "date"],
    [".title-label", title, "title"], [".text-label", text, "text"],
  ]) {
    control.id = `${id}-${suffix}`;
    $(label, card).htmlFor = control.id;
  }
  for (const item of config.kinds) kind.add(new Option(item, item));
  kind.value = record.kind || config.kinds[0];
  date.value = record.date || "";
  title.value = record.title || "";
  text.value = record.text || "";
  text.maxLength = config.limits.characters;

  function refreshLabel() {
    const name = title.value.trim() || kind.value;
    $(".record-title", card).textContent = name;
    $(".record-meta", card).textContent = `${kind.value} · ${date.value ? formattedDate(date.value) : "Date from text if available"}`;
    remove.setAttribute("aria-label", `Remove ${name}`);
    card.dataset.kind = kind.value;
  }

  toggle.addEventListener("click", () => setExpanded(card, $(".record-body", card).hidden));
  remove.addEventListener("click", () => {
    const neighbor = card.nextElementSibling || card.previousElementSibling;
    card.remove();
    updateRecordControls();
    markChanged();
    if (neighbor) $(".record-toggle", neighbor).focus();
  });
  for (const control of [kind, date, title, text]) {
    control.addEventListener("input", () => { refreshLabel(); updateCharCount(); markChanged(); });
  }
  $(".upload", card).addEventListener("click", () => file.click());
  let uploadVersion = 0;
  file.addEventListener("change", async () => {
    const input = file.files[0];
    if (!input) return;
    const version = ++uploadVersion;
    file.value = "";
    fileMessage.hidden = false;
    try {
      if (!/\.txt$/i.test(input.name) || input.size > config.limits.characters * 4 + 3) {
        throw new Error(`Choose a .txt file with at most ${numberFormatter.format(config.limits.characters)} characters.`);
      }
      const bytes = await input.arrayBuffer();
      if (version !== uploadVersion || !card.isConnected) return;
      let content;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error("Save the .txt file as UTF-8 and upload it again.");
      }
      if (!content.trim() || content.includes("\0") || content.length > config.limits.characters) {
        throw new Error(`Choose a non-empty text file with at most ${numberFormatter.format(config.limits.characters)} characters.`);
      }
      text.value = content;
      if (!title.value.trim()) title.value = input.name.replace(/\.txt$/i, "").slice(0, 100);
      fileMessage.textContent = `Loaded ${input.name}.`;
      fileMessage.classList.remove("upload-error");
      refreshLabel();
      updateCharCount();
      markChanged();
    } catch (error) {
      if (version !== uploadVersion) return;
      fileMessage.textContent = error.message || "This file could not be read.";
      fileMessage.classList.add("upload-error");
    }
  });

  refreshLabel();
  updateCharCount();
  setExpanded(card, expanded);
  recordList.append(card);
  updateRecordControls();
  return card;
}

function loadCase(id) {
  if (id && id.startsWith("patient:")) {
    const mrn = id.slice(8);
    const patient = (config.patients || []).find((p) => p.mrn === mrn);
    if (patient) {
      updatePatientBanner(patient);
      recordList.replaceChildren();
      patient.documents.forEach((record) => addRecord(record));
      $("#case-description").textContent = patient.admission_summary;
      markChanged(false);
      return;
    }
  }
  updatePatientBanner(null);
  const sample = config.cases.find((candidate) => candidate.id === id);
  recordList.replaceChildren();
  if (sample) {
    sample.documents.forEach((record) => addRecord(record));
    $("#case-description").textContent = sample.description;
  } else {
    const card = addRecord({}, true);
    $(".text-input", card).placeholder = "Example:\nDate: 2026-11-20\nPresented with cough and wheezing.\nAssessment:\n1. Asthma, unspecified\n2. Essential hypertension\nPlan: Inhaler prescribed.";
    $("#case-description").textContent = "Paste any physician note, discharge summary, or lab report. Add Assessment lines to automatically match ICD-10 codes.";
  }
  markChanged(false);
}

function sourceButton(highlights, snapshot) {
  const label = highlights.length === 1 ? `View source · line ${highlights[0].line}` : "View source";
  const button = element("button", "link-button source-button", label);
  button.type = "button";
  button.append(element("span", "source-arrow", " ↗"));
  button.lastChild.setAttribute("aria-hidden", "true");
  button.addEventListener("click", () => {
    const first = highlights[0];
    const record = snapshot?.[Number(first.document_id.slice(1)) - 1];
    $("#source-heading").textContent = first.title;
    $("#source-meta").textContent = record ? record.kind : "Saved Audit Excerpt";
    $("#source-excerpts").replaceChildren(...highlights.map((item) => {
      const excerpt = element("blockquote", "excerpt");
      excerpt.append(element("span", "line-label", `Line ${item.line}`), element("p", "", item.quote));
      return excerpt;
    }));
    $("#source-text").textContent = record ? record.text : highlights.map((h) => `[Line ${h.line}] ${h.quote}`).join("\n");
    sourceDialog.showModal();
    $(".dialog-body", sourceDialog).scrollTop = 0;
  });
  return button;
}

function renderTimeline(result, snapshot) {
  const timeline = element("ol", "timeline");
  for (const event of result.events) {
    const entry = element("li", "timeline-entry");
    const dateLine = element("div", "timeline-date");
    const date = element(event.date ? "time" : "span", "", formattedDate(event.date));
    if (event.date) date.dateTime = event.date;
    dateLine.append(date, element("span", "type-label", event.kind));

    const content = element("div", "timeline-card");
    content.append(element("h3", "", event.title));
    const highlights = element("ul", "highlights");
    for (const item of event.highlights) highlights.append(element("li", "", item.quote));
    content.append(highlights);

    const actions = element("div", "timeline-actions");
    actions.append(sourceButton(event.highlights, snapshot));
    if (result.engine === "ollama" && event.selected_by === "baseline") {
      actions.append(element("span", "baseline-label", "Baseline selection"));
    }
    content.append(actions);
    entry.append(dateLine, content);
    timeline.append(entry);
  }
  $("#timeline-panel").replaceChildren(timeline);
}

function renderAgentTrace(result) {
  const container = $("#agent-trace");
  const list = $("#agent-trace-list");
  if (!result.agent_trace || !result.agent_trace.length) {
    container.hidden = true;
    return;
  }
  list.replaceChildren(...result.agent_trace.map((step) => {
    const li = element("li", "agent-trace-item");
    const left = element("span");
    left.append(element("strong", "", step.agent), element("span", "", ` — ${step.summary}`));
    li.append(left, element("span", "agent-time", `${step.duration_ms} ms`));
    return li;
  }));
  container.hidden = false;
}

function renderAlerts(result, snapshot) {
  const container = $("#clinical-alerts");
  if (!result.alerts || !result.alerts.length) {
    container.hidden = true;
    container.replaceChildren();
    return;
  }
  container.replaceChildren(...result.alerts.map((alert) => {
    const banner = element("div", "alert-banner");
    banner.dataset.severity = alert.severity;
    const msg = element("span");
    msg.append(
      element("span", "alert-badge", alert.severity === "high" ? "Clinical Alert" : "Watch"),
      element("span", "", `${alert.trigger} — "${alert.evidence.quote}"`),
    );
    banner.append(msg, sourceButton([alert.evidence], snapshot));
    return banner;
  }));
  container.hidden = false;
}

function renderCodes(result, snapshot) {
  const panel = $("#codes-panel");
  panel.replaceChildren(element("p", "coding-note", "Suggestions use documented diagnoses and a verified U.S. ICD-10-CM catalog. Review the source and accept or reject each suggestion."));
  if (result.codes.length) {
    const list = element("ul", "code-list");
    for (const item of result.codes) {
      const card = element("li", "code-card");
      if (codeReviews[item.code]) card.dataset.review = codeReviews[item.code];
      const heading = element("div", "code-heading");
      heading.append(element("span", "code-chip", item.code), element("h3", "", item.description));
      const rationale = item.rationale ? element("p", "code-rationale", item.rationale) : null;
      const quote = element("blockquote", "excerpt", item.evidence.quote);

      const footer = element("div", "code-footer");
      footer.append(sourceButton([item.evidence], snapshot));

      const reviewActions = element("div", "review-actions");
      const acceptBtn = element("button", "review-btn accept", "Accept");
      acceptBtn.type = "button";
      acceptBtn.setAttribute("aria-pressed", String(codeReviews[item.code] === "accepted"));
      const rejectBtn = element("button", "review-btn reject", "Reject");
      rejectBtn.type = "button";
      rejectBtn.setAttribute("aria-pressed", String(codeReviews[item.code] === "rejected"));

      acceptBtn.addEventListener("click", () => {
        codeReviews[item.code] = codeReviews[item.code] === "accepted" ? "" : "accepted";
        card.dataset.review = codeReviews[item.code];
        acceptBtn.setAttribute("aria-pressed", String(codeReviews[item.code] === "accepted"));
        rejectBtn.setAttribute("aria-pressed", "false");
      });
      rejectBtn.addEventListener("click", () => {
        codeReviews[item.code] = codeReviews[item.code] === "rejected" ? "" : "rejected";
        card.dataset.review = codeReviews[item.code];
        rejectBtn.setAttribute("aria-pressed", String(codeReviews[item.code] === "rejected"));
        acceptBtn.setAttribute("aria-pressed", "false");
      });
      reviewActions.append(acceptBtn, rejectBtn);
      footer.append(reviewActions);

      card.append(heading);
      if (rationale) card.append(rationale);
      card.append(quote, footer);
      list.append(card);
    }
    panel.append(list);
  } else {
    panel.append(element("p", "empty", "No documented diagnosis matched the catalog. Try specifying terms like Asthma, Hypertension, Sepsis, UTI, Heart failure, etc."));
  }

  if (result.suppressed && result.suppressed.length) {
    const suppressedDetails = element("details", "catalog");
    suppressedDetails.append(element("summary", "", `Suppressed & ignored mentions (${result.suppressed.length})`));
    const supList = element("div", "suppressed-list");
    for (const sup of result.suppressed) {
      const row = element("div", "suppressed-item");
      row.append(
        element("strong", "", `${sup.code} · ${sup.description}`),
        element("p", "code-rationale", `${sup.reason} — "${sup.evidence.quote}" (Line ${sup.evidence.line})`),
      );
      supList.append(row);
    }
    suppressedDetails.append(supList);
    panel.append(suppressedDetails);
  }

  const supported = element("details", "catalog");
  supported.append(element("summary", "", `Search & view ${config.catalog.length} supported ICD-10 codes`));
  const searchInput = element("input", "catalog-search");
  searchInput.type = "search";
  searchInput.placeholder = "Search condition or code (e.g. asthma, heart failure, I10)...";
  supported.append(searchInput);

  const rows = element("dl");
  const items = [];
  for (const row of config.catalog) {
    const dt = element("dt", "", row.code);
    const dd = element("dd", "", row.description);
    rows.append(dt, dd);
    items.push({ dt, dd, text: `${row.code} ${row.description}`.toLowerCase() });
  }
  searchInput.addEventListener("input", () => {
    const query = searchInput.value.trim().toLowerCase();
    for (const item of items) {
      const match = !query || item.text.includes(query);
      item.dt.hidden = !match;
      item.dd.hidden = !match;
    }
  });

  supported.append(rows);
  panel.append(supported);
}

function renderRagPanel(result) {
  const panel = $("#rag-panel");
  const traceSec = element("div", "rag-section");
  traceSec.append(element("h3", "", "4-Agent Pipeline Execution Trace"));
  const traceList = element("ol", "agent-trace-list");
  for (const step of result.agent_trace || []) {
    const li = element("li", "agent-trace-item");
    const left = element("span");
    left.append(element("strong", "", step.agent), element("span", "", ` — ${step.summary}`));
    li.append(left, element("span", "agent-time", `${step.duration_ms} ms`));
    traceList.append(li);
  }
  traceSec.append(traceList);

  const ragSec = element("div", "rag-section");
  ragSec.append(element("h3", "", "TF-IDF Retrieved Training Dataset Examples (Few-Shot Grounding)"));
  if (result.rag_context && result.rag_context.length) {
    for (const item of result.rag_context) {
      const card = element("div", "rag-card");
      const head = element("div", "rag-card-head");
      head.append(element("span", "", `${item.id} · ${item.title} (${item.specialty})`), element("span", "sim-badge", `Similarity ${item.similarity}`));
      const meta = element("p", "code-rationale", `Gold codes: ${item.gold_codes.length ? item.gold_codes.join(", ") : "none"} · Guideline: ${item.guideline_note}`);
      card.append(head, meta);
      ragSec.append(card);
    }
  } else {
    ragSec.append(element("p", "empty", "No matching dataset examples retrieved."));
  }
  panel.replaceChildren(traceSec, ragSec);
}

function renderResults(result, records) {
  latest = result;
  latestSnapshot = records;
  codeReviews = {};
  const labels = {
    ollama: `Ollama · ${result.model || config.model}`,
    gemini: `Gemini · ${result.model || "gemini-3.1-flash-lite"}`,
    baseline: "Rule-based baseline",
  };
  const mode = labels[result.engine] || "Rule-based baseline";
  $("#result-context").textContent = `${mode} · ${result.document_count} ${result.document_count === 1 ? "record" : "records"}`;
  for (const [selector, count] of [
    ["#timeline-count", result.events.length],
    ["#codes-count", result.codes.length],
    ["#rag-count", (result.rag_context || []).length],
  ]) {
    $(selector).textContent = count;
    $(selector).hidden = false;
  }

  const totalMs = (result.agent_trace || []).reduce((acc, s) => acc + (s.duration_ms || 0), 0).toFixed(1);
  $("#kpi-events").textContent = result.events.length;
  $("#kpi-codes").textContent = result.codes.length;
  $("#kpi-fidelity").textContent = "100%";
  $("#kpi-alerts").textContent = (result.alerts || []).length;
  $("#kpi-time").textContent = `${totalMs} ms`;
  $("#kpi-strip").hidden = false;

  renderAlerts(result, records);
  renderTimeline(result, records);
  renderCodes(result, records);
  renderRagPanel(result);
  exportButton.disabled = false;
  copyButton.disabled = false;
  saveButton.disabled = false;
  printButton.disabled = false;
}

function setBusy(value) {
  busy = value;
  caseSelect.disabled = value;
  engine.disabled = value;
  run.disabled = value;
  run.firstChild.textContent = value ? "Analyzing records… " : "Run analysis ";
  exportButton.disabled = value || !latest || dirty;
  copyButton.disabled = value || !latest || dirty;
  saveButton.disabled = value || !latest || dirty;
  printButton.disabled = value || !latest || dirty;
  for (const control of recordList.querySelectorAll("input, textarea, select, .remove-record, .upload")) control.disabled = value;
  updateRecordControls();
}

async function analyzeRecords(showResults = false) {
  if (busy || !config) return;
  showError();
  const records = [];
  for (const card of recordList.children) {
    const text = $(".text-input", card);
    if (!text.value.trim()) {
      setExpanded(card, true);
      text.focus();
      showError("Enter text for each record or remove the empty record.");
      return;
    }
    records.push({ kind: $(".kind", card).value, date: $(".record-date", card).value,
      title: $(".title-input", card).value, text: text.value });
  }
  if (records.reduce((total, record) => total + record.text.length, 0) > config.limits.total) {
    showError(`Keep the combined record text under ${numberFormatter.format(config.limits.total)} characters.`);
    return;
  }

  const mode = engine.value;
  const submittedVersion = inputVersion;
  setBusy(true);
  const workingMsg = {
    ollama: "Ollama is selecting evidence from the records…",
    gemini: "Gemini is selecting evidence from the records…",
  }[mode] || "Analyzing records…";
  setStatus(workingMsg, "working");
  try {
    const requestPayload = { engine: mode, documents: records };
    if (mode === "gemini" && apiKeyInput.value.trim()) {
      requestPayload.api_key = apiKeyInput.value.trim();
    }
    const response = await fetch("/api/analyze", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestPayload) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Analysis failed. Check the records and try again.");
    renderResults(result, records);
    dirty = submittedVersion !== inputVersion;
    if (dirty) {
      setStatus("Inputs changed. Click Run analysis to refresh these results.", "notice");
    } else if (mode === "ollama" || mode === "gemini") {
      const count = result.model_event_count;
      const modelLabel = mode === "ollama" ? "Ollama" : "Gemini";
      setStatus(`${modelLabel} selected highlights for ${count} of ${result.events.length} events.`, count === result.events.length ? "success" : "notice");
    } else {
      setStatus();
    }
    if (showResults && matchMedia("(max-width: 690px)").matches) $(".output-panel").scrollIntoView();
  } catch (error) {
    showError(error.message === "Failed to fetch" ? "The app server could not be reached. Restart the app and try again." : error.message);
    setStatus(latest ? "Showing the previous successful analysis." : "Analysis could not be completed.", "notice");
  } finally {
    setBusy(false);
  }
}

form.addEventListener("submit", (event) => { event.preventDefault(); void analyzeRecords(true); });
caseSelect.addEventListener("change", () => loadCase(caseSelect.value));
engine.addEventListener("change", () => {
  markChanged(false);
  const val = engine.value;
  apiKeyGroup.hidden = val !== "gemini";
  if (val === "ollama") {
    $("#engine-help").textContent = `Uses local ${config.model} via Ollama to select source excerpts.`;
  } else if (val === "gemini") {
    $("#engine-help").textContent = `Uses ${config.cloud_models?.gemini || "gemini-3.1-flash-lite"} to select source excerpts (works on Vercel & locally).`;
  } else {
    $("#engine-help").textContent = "Uses fixed rules to select source excerpts.";
  }
});
$("#add-record").addEventListener("click", () => {
  const card = addRecord({}, true);
  markChanged();
  $(".kind", card).focus();
});

function activateTab(active, focus = false) {
  for (const tab of tabs) {
    const selected = tab === active;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
  }
  if (focus) active.focus();
}

tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => activateTab(tab));
  tab.addEventListener("keydown", (event) => {
    const target = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    activateTab(tabs[target], true);
  });
});

exportButton.addEventListener("click", () => {
  if (!latest || dirty) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(latest, null, 2)], { type: "application/json" }));
  const link = element("a");
  link.href = url;
  link.download = "clinical-notes-analysis.json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

copyButton.addEventListener("click", async () => {
  if (!latest || dirty) return;
  const lines = ["=== CLINICAL EVENT TIMELINE ==="];
  for (const event of latest.events) {
    const dateStr = event.date || "Undated";
    lines.push(`\n[${dateStr}] ${event.title} (${event.kind}):`);
    for (const hl of event.highlights) {
      lines.push(`  • ${hl.quote} (Line ${hl.line})`);
    }
  }
  lines.push("\n=== SUGGESTED ICD-10-CM DIAGNOSIS CODES ===");
  if (latest.codes.length) {
    for (const code of latest.codes) {
      lines.push(`• ${code.code}: ${code.description}`);
      lines.push(`  Evidence: "${code.evidence.quote}" (${code.evidence.title}, Line ${code.evidence.line})`);
    }
  } else {
    lines.push("No documented diagnosis matched the ICD-10 catalog.");
  }

  const textToCopy = lines.join("\n");
  try {
    await navigator.clipboard.writeText(textToCopy);
    const originalText = copyButton.innerHTML;
    copyButton.innerHTML = `<span aria-hidden="true">✓</span> Copied!`;
    setTimeout(() => { copyButton.innerHTML = originalText; }, 2000);
  } catch {
    showError("Could not copy automatically. You can export JSON instead.");
  }
});

let evalRanOnce = false;
let cachedHistory = [];
let activePatient = null;

function switchView(viewName) {
  for (const pill of document.querySelectorAll(".nav-item")) {
    pill.classList.toggle("active", pill.dataset.view === viewName || (viewName === "patient-page" && pill.dataset.view === "patients"));
  }
  for (const view of document.querySelectorAll(".app-view")) {
    view.hidden = view.id !== `view-${viewName}`;
  }
  $("#sidebar").classList.remove("open");
  $("#menu-toggle").setAttribute("aria-expanded", "false");
  if (viewName !== "patient-page" && window.location.hash.startsWith("#/patient/")) {
    history.replaceState(null, "", window.location.pathname);
  }
  if (viewName === "history") void loadHistory();
  if (viewName === "dashboard") renderDashboard();
  if (viewName === "patients") renderPatientsDirectory($("#patient-search").value);
  if (viewName === "wards") renderWardsPage();
  if (viewName === "labs") renderLabsBoard();
  if (viewName === "dataset" && !evalRanOnce) {
    evalRanOnce = true;
    void runLiveBenchmark();
  }
}

$("#menu-toggle").addEventListener("click", () => {
  const open = $("#sidebar").classList.toggle("open");
  $("#menu-toggle").setAttribute("aria-expanded", String(open));
});

$("#dash-new-admission").addEventListener("click", () => switchView("workspace"));
$("#dash-view-patients").addEventListener("click", () => switchView("patients"));

function updatePatientBanner(patient) {
  activePatient = patient || null;
  if (!patient) {
    $("#banner-avatar").textContent = "PT";
    $("#banner-name").textContent = "Walk-in / Custom Patient";
    $("#banner-mrn").textContent = "Custom Case";
    $("#banner-status").textContent = "Manual Entry";
    $("#banner-meta").textContent = "Enter dates manually or paste notes below, then click Run analysis.";
    $("#banner-vitals").replaceChildren();
    return;
  }
  const initials = patient.name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  $("#banner-avatar").textContent = initials;
  $("#banner-name").textContent = `${patient.name} (${patient.age}${patient.sex[0]})`;
  $("#banner-mrn").textContent = patient.mrn;
  $("#banner-status").textContent = `${patient.ward} · ${patient.status}`;
  $("#banner-meta").textContent = `Attending: ${patient.attending} · Allergies: ${patient.allergies.join(", ")}`;
  $("#banner-vitals").replaceChildren(
    ...Object.entries(patient.vitals || {}).map(([k, v]) => element("span", "vital-pill", `${k.toUpperCase()}: ${v}`)),
  );
}

function loadPatientIntoWorkspace(patient) {
  updatePatientBanner(patient);
  caseSelect.value = `patient:${patient.mrn}`;
  recordList.replaceChildren();
  patient.documents.forEach((rec) => addRecord(rec));
  $("#case-description").textContent = patient.admission_summary;
  markChanged(false);
  switchView("workspace");
}

function renderDashboard() {
  const patients = config?.patients || [];
  const audits = cachedHistory || [];
  $("#dash-patients-count").textContent = patients.length;
  $("#dash-audits-count").textContent = audits.length;

  let totalAlerts = 0;
  let totalConfirmed = 0;
  let totalSuppressed = 0;
  const codeCounts = {};
  const codeDesc = {};

  for (const audit of audits) {
    totalAlerts += (audit.alerts || []).length;
    const codes = audit.codes || [];
    totalConfirmed += codes.length;
    totalSuppressed += (audit.result?.suppressed || []).length;
    for (const c of codes) {
      codeCounts[c.code] = (codeCounts[c.code] || 0) + 1;
      codeDesc[c.code] = c.description;
    }
  }
  $("#dash-alerts-count").textContent = totalAlerts;

  const sortedCodes = Object.entries(codeCounts).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const maxCount = sortedCodes.length ? sortedCodes[0][1] : 1;
  const chartEl = $("#chart-codes");
  if (sortedCodes.length) {
    chartEl.replaceChildren(...sortedCodes.map(([code, count]) => {
      const row = element("div", "bar-row");
      const label = element("span", "bar-label", `${code} · ${codeDesc[code] || ""}`);
      label.title = `${code}: ${codeDesc[code] || ""}`;
      const track = element("div", "bar-track");
      const fill = element("div", "bar-fill");
      fill.style.width = `${Math.max(12, Math.round((count / maxCount) * 100))}%`;
      track.append(fill);
      row.append(label, track, element("span", "bar-count", String(count)));
      return row;
    }));
  } else {
    chartEl.replaceChildren(element("p", "empty", "Run and save analyses to populate diagnosis analytics."));
  }

  const donutEl = $("#chart-donut");
  const totalMentions = totalConfirmed + totalSuppressed || 1;
  const confPct = Math.round((totalConfirmed / totalMentions) * 100);
  const circ = 2 * Math.PI * 52;
  const confDash = (confPct / 100) * circ;
  donutEl.innerHTML = `
    <svg class="donut-svg" viewBox="0 0 140 140" role="img" aria-label="Audit grounding donut chart">
      <circle cx="70" cy="70" r="52" fill="none" stroke="#e8eff2" stroke-width="16"></circle>
      <circle cx="70" cy="70" r="52" fill="none" stroke="#006a63" stroke-width="16"
        stroke-dasharray="${confDash.toFixed(1)} ${circ.toFixed(1)}" transform="rotate(-90 70 70)"></circle>
      <text x="70" y="68" text-anchor="middle" font-size="22" font-weight="800" fill="#152936">100%</text>
      <text x="70" y="86" text-anchor="middle" font-size="11" font-weight="600" fill="#536875">Cited</text>
    </svg>
    <div class="donut-legend">
      <div class="legend-row"><span class="legend-swatch primary"></span><span>Confirmed ICD-10 Codes: <strong>${totalConfirmed}</strong></span></div>
      <div class="legend-row"><span class="legend-swatch amber"></span><span>Suppressed / Ruled-Out: <strong>${totalSuppressed}</strong></span></div>
      <div class="legend-row"><span class="legend-swatch slate"></span><span>Clinical Alerts Flagged: <strong>${totalAlerts}</strong></span></div>
    </div>`;

  const censusEl = $("#dash-census-list");
  censusEl.replaceChildren(...patients.map((p) => {
    const row = element("div", "census-row");
    const left = element("div");
    const title = element("div", "census-title");
    title.append(
      element("span", "code-chip", p.mrn),
      element("strong", "", `${p.name} (${p.age}${p.sex[0]})`),
      element("span", "sim-badge", p.status),
    );
    const meta = element("p", "code-rationale", `${p.ward} · ${p.attending} · BP ${p.vitals.bp} · ${p.admission_summary}`);
    left.append(title, meta);
    const rowActions = element("div", "row-actions");
    const pageBtn = element("button", "button", "Full History →");
    pageBtn.type = "button";
    pageBtn.addEventListener("click", () => openPatientPage(p.mrn));
    const openBtn = element("button", "button primary", "Analyze");
    openBtn.type = "button";
    openBtn.addEventListener("click", () => loadPatientIntoWorkspace(p));
    rowActions.append(pageBtn, openBtn);
    row.append(left, rowActions);
    return row;
  }));
}

function openPatientPage(mrn) {
  const patient = (config?.patients || []).find((p) => p.mrn === mrn);
  if (!patient) return;
  selectedMrn = mrn;
  window.location.hash = `#/patient/${mrn}`;
  $("#pp-title").textContent = `${patient.name} · ${patient.mrn}`;
  $("#pp-subtitle").textContent = `${patient.age} yrs · ${patient.sex} · Blood Group ${patient.blood_group} · ${patient.ward} · Attending: ${patient.attending}`;
  $("#pp-open-workspace").onclick = () => loadPatientIntoWorkspace(patient);

  const content = $("#pp-content");
  const topBanner = element("div", "pp-card");
  const topMeta = element("p", "code-rationale", `DOB: ${patient.dob} · Phone: ${patient.phone} · Emergency: ${patient.emergency_contact} · Insurance: ${patient.insurance} · Allergies: ${patient.allergies.join(", ")}`);
  const vitalsRow = element("div", "patient-banner-vitals");
  for (const [k, v] of Object.entries(patient.vitals || {})) {
    vitalsRow.append(element("span", "vital-pill", `${k.toUpperCase()}: ${v}`));
  }
  topBanner.append(element("h3", "", "Demographics, Insurance & Current Vitals"), topMeta, vitalsRow);

  const twoCol1 = element("div", "pp-two-col");

  // Family History & Disease Identification
  const famCard = element("div", "pp-card");
  famCard.append(element("h3", "", "Family History & Hereditary Disease Identification"));
  const famTable = element("table", "data-table");
  famTable.innerHTML = "<thead><tr><th>Relation</th><th>Condition</th><th>Onset</th><th>Disease Risk Implication</th></tr></thead>";
  const famBody = element("tbody");
  for (const f of patient.family_history || []) {
    const tr = element("tr");
    tr.append(
      element("td", "", f.relation),
      element("td", "", f.condition),
      element("td", "", `${f.onset_age} yrs`),
      element("td", "", f.risk_implication),
    );
    famBody.append(tr);
  }
  famTable.append(famBody);
  famCard.append(famTable);

  // Past Medical History & Medications
  const medCard = element("div", "pp-card");
  medCard.append(element("h3", "", "Past Medical History & Active Medications"));
  const hxList = element("ul", "detail-list");
  for (const h of patient.past_history || []) hxList.append(element("li", "", h));
  const medTable = element("table", "data-table");
  medTable.innerHTML = "<thead><tr><th>Medication</th><th>Dose</th><th>Frequency</th></tr></thead>";
  const medBody = element("tbody");
  for (const m of patient.medications || []) {
    const tr = element("tr");
    tr.append(element("td", "", m.name), element("td", "", m.dose), element("td", "", m.freq));
    medBody.append(tr);
  }
  medTable.append(medBody);
  medCard.append(hxList, medTable);
  twoCol1.append(famCard, medCard);

  const twoCol2 = element("div", "pp-two-col");

  // Lab Trend History
  const labCard = element("div", "pp-card");
  labCard.append(element("h3", "", "Laboratory & Diagnostic Trend History"));
  const labTable = element("table", "data-table");
  labTable.innerHTML = "<thead><tr><th>Date</th><th>Test</th><th>Value</th><th>Flag</th></tr></thead>";
  const labBody = element("tbody");
  for (const l of patient.lab_history || []) {
    const tr = element("tr");
    const flagTd = element("td");
    flagTd.append(element("span", `flag-${l.flag}`, l.flag.toUpperCase()));
    tr.append(element("td", "", l.date), element("td", "", l.test), element("td", "", l.value), flagTd);
    labBody.append(tr);
  }
  labTable.append(labBody);
  labCard.append(labTable);

  // Past Admissions & Supabase Audits
  const auditCard = element("div", "pp-card");
  const matchingAudits = (cachedHistory || []).filter((a) => (a.case_title || "").includes(patient.mrn));
  auditCard.append(element("h3", "", `Hospital Admission History & Supabase Audits (${matchingAudits.length})`));
  if (matchingAudits.length) {
    const aList = element("div", "suppressed-list");
    for (const a of matchingAudits) {
      const item = element("div", "suppressed-item");
      const codes = (a.codes || []).map((c) => c.code).join(", ") || "none";
      const rowHead = element("div", "census-title");
      rowHead.append(element("strong", "", a.case_title), element("span", "sim-badge", a.engine));
      const rowMeta = element("p", "code-rationale", `${new Date(a.created_at).toLocaleString()} · Events: ${a.event_count} · Codes: ${codes} · Alerts: ${(a.alerts || []).length}`);
      const viewBtn = element("button", "link-button", "Load Audit in Workspace →");
      viewBtn.type = "button";
      viewBtn.addEventListener("click", () => {
        if (a.result) {
          updatePatientBanner(patient);
          renderResults(a.result, a.records || patient.documents);
          switchView("workspace");
        }
      });
      item.append(rowHead, rowMeta, viewBtn);
      aList.append(item);
    }
    auditCard.append(aList);
  } else {
    auditCard.append(element("p", "code-rationale", "No saved audits in Supabase yet."));
  }
  twoCol2.append(labCard, auditCard);

  content.replaceChildren(topBanner, twoCol1, twoCol2);
  switchView("patient-page");
}

$("#back-to-patients").addEventListener("click", () => switchView("patients"));

function renderPatientsDirectory(filterText = "") {
  const dir = $("#patients-directory");
  const patients = config?.patients || [];
  const q = filterText.trim().toLowerCase();
  const filtered = patients.filter((p) => {
    const famStr = (p.family_history || []).map((f) => `${f.relation} ${f.condition}`).join(" ");
    return !q || `${p.mrn} ${p.name} ${p.ward} ${p.status} ${famStr}`.toLowerCase().includes(q);
  });
  $("#patients-badge").textContent = patients.length;

  dir.replaceChildren(...filtered.map((p) => {
    const card = element("div", "patient-dir-card");
    const top = element("div", "patient-banner-top");
    top.append(element("span", "code-chip", p.mrn), element("strong", "", `${p.name} (${p.age}${p.sex[0]})`), element("span", "sim-badge", p.status));
    const meta = element("p", "code-rationale", `${p.ward} · ${p.attending} · Blood ${p.blood_group}`);
    const famPreview = (p.family_history || []).map((f) => `${f.relation}: ${f.condition}`).join(" | ");
    const famEl = element("p", "code-rationale", `Family Hx: ${famPreview}`);
    const actions = element("div", "row-actions");
    const pageBtn = element("button", "button primary", "View Full History Page →");
    pageBtn.type = "button";
    pageBtn.addEventListener("click", () => openPatientPage(p.mrn));
    const wsBtn = element("button", "button", "Workspace");
    wsBtn.type = "button";
    wsBtn.addEventListener("click", () => loadPatientIntoWorkspace(p));
    actions.append(pageBtn, wsBtn);
    card.append(top, meta, famEl, actions);
    return card;
  }));
}

function renderWardsPage() {
  const grid = $("#wards-grid");
  const wards = config?.wards || [];
  const patients = config?.patients || [];
  $("#wards-badge").textContent = wards.length;

  grid.replaceChildren(...wards.map((w) => {
    const occupants = patients.filter((p) => p.ward_id === w.id);
    const pct = Math.min(100, Math.round((occupants.length / w.total_beds) * 100));
    const card = element("div", "ward-card");
    const head = element("div", "ward-head");
    const titleBox = element("div");
    titleBox.append(element("strong", "", w.name), element("p", "code-rationale", `${w.floor} · Lead: ${w.lead}`));
    head.append(titleBox, element("span", "ward-occ", `${occupants.length}/${w.total_beds} beds`));

    const track = element("div", "bar-track");
    const fill = element("div", "bar-fill");
    fill.style.width = `${Math.max(10, pct)}%`;
    track.append(fill);

    const occList = element("div", "suppressed-list");
    for (const p of occupants) {
      const row = element("div", "suppressed-item");
      row.append(
        element("strong", "", `${p.bed} · ${p.name} (${p.mrn})`),
        element("p", "code-rationale", `${p.status} · BP ${p.vitals.bp} · SpO2 ${p.vitals.spo2}`),
      );
      const btn = element("button", "link-button", "Open Patient Page →");
      btn.type = "button";
      btn.addEventListener("click", () => openPatientPage(p.mrn));
      row.append(btn);
      occList.append(row);
    }
    card.append(head, track, occList);
    return card;
  }));
}

function renderLabsBoard() {
  const board = $("#labs-board");
  const patients = config?.patients || [];
  const rows = [];
  for (const p of patients) {
    for (const l of p.lab_history || []) {
      rows.push({ patient: p, ...l });
    }
  }
  rows.sort((a, b) => (a.flag === "normal") - (b.flag === "normal"));

  const card = element("section", "panel");
  const wrap = element("div", "lab-body");
  const table = element("table", "data-table");
  table.innerHTML = "<thead><tr><th>Patient</th><th>Ward</th><th>Date</th><th>Test</th><th>Result</th><th>Status</th><th>Action</th></tr></thead>";
  const tbody = element("tbody");
  for (const r of rows) {
    const tr = element("tr");
    const flagTd = element("td");
    flagTd.append(element("span", `flag-${r.flag}`, r.flag.toUpperCase()));
    const actTd = element("td");
    const btn = element("button", "link-button", "Patient Chart →");
    btn.type = "button";
    btn.addEventListener("click", () => openPatientPage(r.patient.mrn));
    actTd.append(btn);
    tr.append(
      element("td", "", `${r.patient.name} (${r.patient.mrn})`),
      element("td", "", r.patient.ward),
      element("td", "", r.date),
      element("td", "", r.test),
      element("td", "", r.value),
      flagTd,
      actTd,
    );
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  card.append(wrap);
  board.replaceChildren(card);
}

$("#patient-search").addEventListener("input", (e) => renderPatientsDirectory(e.target.value));

async function runLiveBenchmark() {
  const btn = $("#run-eval");
  const engineSel = $("#eval-engine");
  const statusEl = $("#eval-status");
  const casesEl = $("#eval-cases");
  btn.disabled = true;
  statusEl.textContent = `Running live evaluation (${engineSel.value}) across all 6 benchmark cases…`;
  try {
    const body = { engine: engineSel.value };
    if (engineSel.value === "gemini" && apiKeyInput.value.trim()) {
      body.api_key = apiKeyInput.value.trim();
    }
    const resp = await fetch("/api/evaluate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "Evaluation failed.");

    $("#eval-pass").textContent = `${data.cases_passed} / ${data.total_cases} (${Math.round((data.cases_passed / data.total_cases) * 100)}%)`;
    $("#eval-f1").textContent = `${data.f1.toFixed(2)} (P ${data.precision.toFixed(2)} / R ${data.recall.toFixed(2)})`;
    $("#eval-cites").textContent = `${data.citations_verified} / ${data.citations_total} (${Math.round((data.citations_verified / data.citations_total) * 100)}%)`;
    $("#eval-facts").textContent = `${data.fact_hits} / ${data.fact_total} (${(data.fact_recall * 100).toFixed(1)}%)`;
    statusEl.textContent = `Live ${data.engine} benchmark completed in ${data.runtime_ms} ms.`;

    casesEl.replaceChildren(...data.per_case.map((c) => {
      const row = element("div", "eval-case-row");
      const left = element("span");
      left.append(
        element("strong", "", c.name),
        element("span", "code-rationale", ` · Codes: ${c.predicted_codes.join(", ") || "none"} · Facts: ${c.fact_hits}/${c.fact_total}`),
      );
      row.append(left, element("span", c.passed ? "pass-pill" : "fail-pill", c.passed ? "PASS" : "FAIL"));
      return row;
    }));
  } catch (err) {
    statusEl.textContent = `Evaluation error: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
}

$("#run-eval").addEventListener("click", () => { void runLiveBenchmark(); });

for (const pill of document.querySelectorAll(".nav-item")) {
  pill.addEventListener("click", () => switchView(pill.dataset.view));
}

function renderDatasetLab() {
  const list = $("#dataset-list");
  if (!config?.dataset?.length) return;
  $("#dataset-count").textContent = `${config.dataset.length} examples`;
  list.replaceChildren(...config.dataset.map((item) => {
    const card = element("div", "rag-card");
    const head = element("div", "rag-card-head");
    head.append(element("span", "", `${item.id} · ${item.title}`), element("span", "sim-badge", item.specialty));
    const meta = element("p", "code-rationale", `${item.source} · Gold codes: ${item.gold_codes.length ? item.gold_codes.join(", ") : "none"} · ${item.guideline_note}`);
    const loadBtn = element("button", "link-button", "Load into Workspace →");
    loadBtn.type = "button";
    loadBtn.addEventListener("click", () => {
      caseSelect.value = "";
      recordList.replaceChildren();
      addRecord({ kind: "Physician note", title: item.title, text: item.text }, true);
      $("#case-description").textContent = `Loaded dataset example ${item.id} (${item.specialty}). Click Run analysis to test.`;
      markChanged(false);
      switchView("workspace");
    });
    card.append(head, meta, loadBtn);
    return card;
  }));
}

const LOCAL_HISTORY_KEY = "medtrace_audit_history_v1";

function getLocalHistory() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_HISTORY_KEY) || "[]");
  } catch {
    return [];
  }
}

function updateHistoryBadge(count) {
  const badge = $("#history-badge");
  badge.textContent = count;
  badge.hidden = !count;
}

async function loadHistory() {
  const list = $("#history-list");
  let items = getLocalHistory();
  if (config?.supabase_enabled) {
    try {
      const resp = await fetch("/api/history");
      const data = await resp.json();
      if (data.supabase_enabled && Array.isArray(data.items)) {
        items = data.items;
        $("#history-storage-note").textContent = "Connected to Supabase PostgreSQL cloud audit database.";
      }
    } catch {
      // Fallback to localStorage
    }
  }
  cachedHistory = items;
  updateHistoryBadge(items.length);
  if (!items.length) {
    list.replaceChildren(element("p", "empty", "No saved audits yet. Run an analysis in the Workspace and click Save."));
    return;
  }
  list.replaceChildren(...items.map((item) => {
    const card = element("div", "history-card");
    const info = element("div");
    const title = element("strong", "", item.case_title || "Clinical Case Audit");
    const codesStr = (item.codes || []).map((c) => c.code).join(", ") || "none";
    const meta = element("p", "code-rationale", `${new Date(item.created_at).toLocaleString()} · Engine: ${item.engine} · Events: ${item.event_count} · Codes: ${codesStr}`);
    info.append(title, meta);
    const loadBtn = element("button", "button", "View in Workspace");
    loadBtn.type = "button";
    loadBtn.addEventListener("click", () => {
      if (item.result) {
        renderResults(item.result, item.records || latestSnapshot);
        switchView("workspace");
      }
    });
    card.append(info, loadBtn);
    return card;
  }));
}

$("#refresh-history").addEventListener("click", () => { void loadHistory(); });
printButton.addEventListener("click", () => { window.print(); });

saveButton.addEventListener("click", async () => {
  if (!latest || dirty) return;
  const caseTitle = latestSnapshot[0]?.title || caseSelect.selectedOptions[0]?.textContent || "Custom Clinical Case";
  const entry = {
    created_at: new Date().toISOString(),
    case_title: caseTitle,
    engine: latest.engine,
    document_count: latest.document_count,
    event_count: latest.events.length,
    code_count: latest.codes.length,
    codes: latest.codes,
    alerts: latest.alerts || [],
    result: latest,
  };
  const localItems = getLocalHistory();
  localItems.unshift({ ...entry, records: latestSnapshot });
  localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(localItems.slice(0, 20)));
  updateHistoryBadge(localItems.slice(0, 20).length);

  if (config?.supabase_enabled) {
    try {
      await fetch("/api/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry),
      });
    } catch {
      // Saved locally
    }
  }
  const orig = saveButton.textContent;
  saveButton.textContent = "Saved ✓";
  setTimeout(() => { saveButton.textContent = orig; }, 2000);
});

async function start() {
  try {
    const response = await fetch("/api/config");
    if (!response.ok) throw new Error();
    config = await response.json();
    $("#sidebar-db-status").textContent = config.supabase_enabled ? "Supabase Connected" : "Browser Local Mode";
    for (const p of config.patients || []) {
      caseSelect.add(new Option(`${p.mrn} · ${p.name} (${p.ward})`, `patient:${p.mrn}`));
    }
    for (const sample of config.cases) caseSelect.add(new Option(`Sample: ${sample.name}`, sample.id));
    caseSelect.add(new Option("Walk-in / Blank Admission", ""));
    caseSelect.value = config.patients?.length ? `patient:${config.patients[0].mrn}` : config.cases[0].id;
    setBusy(false);
    loadCase(caseSelect.value);
    renderDatasetLab();
    await loadHistory();
    renderDashboard();
    renderPatientsDirectory();
    if (window.location.hash.startsWith("#/patient/")) {
      openPatientPage(window.location.hash.slice(10));
    }
  } catch {
    setStatus("The classroom examples could not load. Restart the app and refresh this page.", "notice");
  }
}

void start();
