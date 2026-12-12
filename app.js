const STORAGE_KEY = "eventlens_saved_events_v1";

const FIELD_CONFIG = [
  { key: "dates_and_timings", label: "Dates & Timings" },
  { key: "registration_deadline", label: "Registration Deadline" },
  { key: "mode_and_venue", label: "Mode & Venue" },
  { key: "eligibility", label: "Eligibility" },
  { key: "team_size", label: "Team Size" },
  { key: "registration_fee", label: "Registration Fee" },
  { key: "theme_and_tracks", label: "Theme & Tracks" },
  { key: "prizes", label: "Prizes & Perks" },
  { key: "judging_criteria", label: "Judging Criteria" }
];

let currentRecord = null;
let chatInteractionId = null;
let loadingTimer = null;

// DOM references
const analyzeForm = document.getElementById("analyze-form");
const urlInput = document.getElementById("event-url-input");
const analyzeBtn = document.getElementById("analyze-btn");
const loadingPanel = document.getElementById("loading-panel");
const loadingTitle = document.getElementById("loading-title");
const loadingStep = document.getElementById("loading-step");
const errorPanel = document.getElementById("error-panel");
const workspace = document.getElementById("results-workspace");
const historyBar = document.getElementById("history-bar");
const historyChips = document.getElementById("history-chips");

const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const chatSendBtn = document.getElementById("chat-send-btn");
const chatMessages = document.getElementById("chat-messages");

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function safeUrl(url = "") {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

function loadSavedEvents() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveEventRecord(record) {
  const existing = loadSavedEvents().filter((item) => item.submitted_url !== record.submitted_url);
  const updated = [record, ...existing].slice(0, 6);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  renderHistoryChips();
}

function renderHistoryChips() {
  const saved = loadSavedEvents();
  if (!saved.length) {
    historyBar.hidden = true;
    return;
  }
  historyBar.hidden = false;
  historyChips.innerHTML = "";
  saved.forEach((item) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip";
    btn.textContent = item.dossier?.event_name || item.submitted_url;
    btn.addEventListener("click", () => {
      urlInput.value = item.submitted_url;
      loadRecordIntoUI(item);
    });
    historyChips.appendChild(btn);
  });
}

function setLoading(isLoading) {
  analyzeBtn.disabled = isLoading;
  loadingPanel.hidden = !isLoading;
  if (isLoading) {
    errorPanel.hidden = true;
    const steps = [
      ["Reading submitted event page...", "Extracting event name, organizer, venue, and timings."],
      ["Auditing missing rules & tracks...", "Checking whether prizes, eligibility, or deadlines are published elsewhere."],
      ["Cross-checking official web sources...", "Matching event name, dates, and venue before merging details."]
    ];
    let idx = 0;
    loadingTitle.textContent = steps[0][0];
    loadingStep.textContent = steps[0][1];
    loadingTimer = setInterval(() => {
      idx = (idx + 1) % steps.length;
      loadingTitle.textContent = steps[idx][0];
      loadingStep.textContent = steps[idx][1];
    }, 3200);
  } else if (loadingTimer) {
    clearInterval(loadingTimer);
    loadingTimer = null;
  }
}

function showError(msg) {
  errorPanel.textContent = msg;
  errorPanel.hidden = false;
}

function switchTab(tabName) {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    const isActive = panel.id === `tab-${tabName}`;
    panel.hidden = !isActive;
    panel.classList.toggle("active", isActive);
  });
}

function renderSourceBadge(field) {
  const href = safeUrl(field.source_url);
  if (field.source_type === "from_pasted_link") {
    const label = escapeHtml(field.source_label || "Pasted Link");
    return href
      ? `<span class="pill pill-pasted">From Pasted Link &bull; <a class="source-link" href="${href}" target="_blank" rel="noopener noreferrer">${label} &#8599;</a></span>`
      : `<span class="pill pill-pasted">From Pasted Link</span>`;
  }
  if (field.source_type === "from_the_web") {
    const label = escapeHtml(field.source_label || "Official Web Source");
    return href
      ? `<span class="pill pill-web">From Web &bull; <a class="source-link" href="${href}" target="_blank" rel="noopener noreferrer">${label} &#8599;</a></span>`
      : `<span class="pill pill-web">From Web</span>`;
  }
  return `<span class="pill pill-missing">Not publicly listed</span>`;
}

function loadRecordIntoUI(record) {
  currentRecord = record;
  chatInteractionId = null;
  const d = record.dossier;

  workspace.hidden = false;
  errorPanel.hidden = true;
  switchTab("summary");

  // Hero header
  document.getElementById("event-title").textContent = d.event_name || "Untitled Event";
  document.getElementById("event-organizer").textContent = d.organizer
    ? `Organized by ${d.organizer}`
    : "";
  document.getElementById("event-category-badge").textContent = d.event_category || "Event";
  document.getElementById("event-tldr").textContent = d.tldr || "";
  document.getElementById("enrichment-banner").textContent = d.enrichment_note || "";

  const statusBadge = document.getElementById("enrichment-status-badge");
  if (d.enrichment_status === "enriched_from_web") {
    statusBadge.className = "pill pill-web";
    statusBadge.textContent = "Smart Enriched from Web";
  } else if (d.enrichment_status === "complete_on_page") {
    statusBadge.className = "pill pill-pasted";
    statusBadge.textContent = "Complete on Pasted Link";
  } else {
    statusBadge.className = "pill pill-partial";
    statusBadge.textContent = "Verified Basic Details Only";
  }

  const regField = d.details?.registration_link;
  const regUrl =
    safeUrl(regField?.source_url) ||
    safeUrl(regField?.value) ||
    safeUrl(record.submitted_url);
  const regCta = document.getElementById("register-cta");
  if (regUrl) {
    regCta.href = regUrl;
    regCta.hidden = false;
  } else {
    regCta.hidden = true;
  }

  // Verified Summary Grid
  const grid = document.getElementById("details-grid");
  grid.innerHTML = FIELD_CONFIG.map(({ key, label }) => {
    const field = d.details?.[key] || {
      value: "Not specified",
      source_type: "not_found",
      source_label: "Not listed",
      source_url: ""
    };
    const isMissing = field.source_type === "not_found" || field.value === "Not specified";
    return `
      <article class="detail-card">
        <div>
          <div class="detail-label">${escapeHtml(label)}</div>
          <div class="detail-value ${isMissing ? "is-missing" : ""}">${escapeHtml(field.value)}</div>
        </div>
        <div>${renderSourceBadge(field)}</div>
      </article>
    `;
  }).join("");

  // Verified Sources List
  const sourcesList = document.getElementById("verified-sources-list");
  const sources = record.verified_sources || [];
  sourcesList.innerHTML = sources.length
    ? sources
        .map((src) => {
          const href = safeUrl(src.url);
          if (!href) return "";
          const badge = src.origin === "pasted_link" ? "[Pasted Link]" : "[Web Source]";
          return `<li><span class="muted">${badge}</span> <a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.title)}</a></li>`;
        })
        .join("")
    : `<li class="muted">Only the submitted URL was referenced.</li>`;

  // Adaptive Prep Guide
  const prep = d.prep_guide || {};
  document.getElementById("prep-strategy-text").textContent = prep.strategy_summary || "";

  const toolsRow = document.getElementById("prep-tools-row");
  toolsRow.innerHTML = (prep.recommended_tools || [])
    .map((tool) => `<span class="pill pill-accent">${escapeHtml(tool)}</span>`)
    .join("");

  const prereqsList = document.getElementById("prep-prereqs-list");
  prereqsList.innerHTML = (prep.prerequisites || [])
    .map(
      (item) => `
      <div class="prereq-item">
        <span class="prereq-cat">${escapeHtml(item.category)}</span>
        <strong>${escapeHtml(item.title)}</strong>
        <p class="muted">${escapeHtml(item.why_it_matters)}</p>
      </div>`
    )
    .join("");

  renderChecklist(record.submitted_url, prep.checklist || []);

  // Reset Chat & Quick Questions
  chatMessages.innerHTML = "";
  appendChatMessage(
    "ai",
    `I've loaded the verified details for ${d.event_name}. Ask me anything about eligibility, fees, tracks, deadlines, or how to prepare.`
  );

  const quickQBox = document.getElementById("quick-questions");
  quickQBox.innerHTML = "";
  (d.quick_questions || []).forEach((q) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip";
    btn.textContent = q;
    btn.addEventListener("click", () => sendChatQuestion(q));
    quickQBox.appendChild(btn);
  });
}

function renderChecklist(eventKey, items) {
  const checkKey = `eventlens_checks_${eventKey}`;
  let checkedState = {};
  try {
    checkedState = JSON.parse(localStorage.getItem(checkKey) || "{}");
  } catch {
    checkedState = {};
  }

  const container = document.getElementById("prep-checklist");
  container.innerHTML = "";

  items.forEach((text, index) => {
    const label = document.createElement("label");
    label.className = `check-item ${checkedState[index] ? "done" : ""}`;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(checkedState[index]);

    checkbox.addEventListener("change", () => {
      checkedState[index] = checkbox.checked;
      label.classList.toggle("done", checkbox.checked);
      localStorage.setItem(checkKey, JSON.stringify(checkedState));
    });

    const span = document.createElement("span");
    span.textContent = text;

    label.appendChild(checkbox);
    label.appendChild(span);
    container.appendChild(label);
  });
}

function appendChatMessage(role, text, sources = []) {
  const div = document.createElement("div");
  div.className = `msg ${role === "user" ? "msg-user" : "msg-ai"}`;
  div.textContent = text;

  if (sources.length) {
    const srcBar = document.createElement("div");
    srcBar.className = "msg-sources";
    srcBar.innerHTML =
      `<span class="muted">Sources:</span> ` +
      sources
        .map((s) => {
          const href = safeUrl(s.url);
          return href
            ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title)}</a>`
            : "";
        })
        .join("");
    div.appendChild(srcBar);
  }

  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

async function sendChatQuestion(questionText) {
  if (!currentRecord || !questionText.trim()) return;

  const cleanQ = questionText.trim();
  appendChatMessage("user", cleanQ);
  chatInput.value = "";
  chatSendBtn.disabled = true;

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: cleanQ,
        eventDossier: currentRecord.dossier,
        submittedUrl: currentRecord.submitted_url,
        previousInteractionId: chatInteractionId
      })
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.details ? `${data.error} (${data.details})` : (data.error || "Chat request failed."));
    }

    if (data.interaction_id) {
      chatInteractionId = data.interaction_id;
    }
    appendChatMessage("ai", data.answer, data.sources || []);
  } catch (err) {
    appendChatMessage("ai", `Error: ${err.message}`);
  } finally {
    chatSendBtn.disabled = false;
    chatInput.focus();
  }
}

// Event Listeners
analyzeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const rawUrl = urlInput.value.trim();
  if (!rawUrl) return;

  setLoading(true);
  try {
    const res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: rawUrl })
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.details ? `${data.error} (${data.details})` : (data.error || "Failed to analyze link."));
    }

    saveEventRecord(data);
    loadRecordIntoUI(data);
  } catch (err) {
    showError(err.message);
  } finally {
    setLoading(false);
  }
});

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sendChatQuestion(chatInput.value);
});

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

renderHistoryChips();