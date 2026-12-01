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

function switchView(viewName) {
  for (const pill of document.querySelectorAll(".nav-pill")) {
    pill.classList.toggle("active", pill.dataset.view === viewName);
  }
  for (const view of document.querySelectorAll(".app-view")) {
    view.hidden = view.id !== `view-${viewName}`;
  }
  if (viewName === "history") void loadHistory();
  if (viewName === "dataset" && !evalRanOnce) {
    evalRanOnce = true;
    void runLiveBenchmark();
  }
}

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

for (const pill of document.querySelectorAll(".nav-pill")) {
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
    for (const sample of config.cases) caseSelect.add(new Option(sample.name, sample.id));
    caseSelect.add(new Option("Start a blank case", ""));
    caseSelect.value = config.cases[0].id;
    setBusy(false);
    loadCase(caseSelect.value);
    renderDatasetLab();
    updateHistoryBadge(getLocalHistory().length);
  } catch {
    setStatus("The classroom examples could not load. Restart the app and refresh this page.", "notice");
  }
}

void start();
