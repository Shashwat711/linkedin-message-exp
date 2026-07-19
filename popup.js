// popup.js

const scanBtn = document.getElementById("scanBtn");
const exportBtn = document.getElementById("exportBtn");
const exportConvosBtn = document.getElementById("exportConvosBtn");
const triageBtn = document.getElementById("triageBtn");
const draftRepliesBtn = document.getElementById("draftRepliesBtn");
const statusEl = document.getElementById("status");
const summaryEl = document.getElementById("summary");
const maxScrollsEl = document.getElementById("maxScrolls");
const maxThreadsEl = document.getElementById("maxThreads");
const perThreadLimitEl = document.getElementById("perThreadLimit");
const previewArea = document.getElementById("previewArea");

const apiKeyEl = document.getElementById("apiKey");
const modelSelectEl = document.getElementById("modelSelect");
const concurrencyEl = document.getElementById("concurrency");
const personaEl = document.getElementById("persona");
const saveSettingsBtn = document.getElementById("saveSettingsBtn");

const SETTINGS_KEY = "lix_ai_settings_v1";
let settings = { apiKey: "", model: "claude-opus-4-7", concurrency: 5, persona: "" };
let lastScan = [];
let lastLogs = [];

// Settings load/save
async function loadSettings() {
  try {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    if (stored?.[SETTINGS_KEY]) settings = { ...settings, ...stored[SETTINGS_KEY] };
  } catch (e) { /* ignore */ }
  apiKeyEl.value = settings.apiKey || "";
  modelSelectEl.value = settings.model || "claude-opus-4-7";
  concurrencyEl.value = settings.concurrency || 5;
  personaEl.value = settings.persona || "";
}

async function saveSettings() {
  settings = {
    apiKey: apiKeyEl.value.trim(),
    model: modelSelectEl.value,
    concurrency: Math.max(1, Math.min(10, Number(concurrencyEl.value) || 5)),
    persona: personaEl.value.trim(),
  };
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  setStatus("Settings saved.");
}

saveSettingsBtn.addEventListener("click", saveSettings);
loadSettings();

// UI helpers
function setStatus(msg) { statusEl.textContent = msg || ""; }
function setSummary(data) {
  if (!data?.length) { summaryEl.textContent = ""; return; }
  const followUp = data.filter(d => d.status === "Need to follow up").length;
  const needReply = data.filter(d => d.status === "Need to reply").length;
  const unread = data.filter(d => d.status === "Unread").length;
  summaryEl.textContent =
    `Threads: ${data.length} • Need to follow up: ${followUp} • Need to reply: ${needReply} • Unread: ${unread}`;
}
// <-- Helper to show data in the preview box
function setPreview(data) {
  if (typeof data === 'string') {
    previewArea.value = data;
  } else {
    // Format as a readable string instead of JSON
    const previewText = data.map(t => 
        `==================================\n` +
        `THREAD: ${t.name}\n` +
        `URL: ${t.threadUrl}\n` +
        `==================================\n` +
        `${t.conversationString}\n\n`
    ).join('');
    previewArea.value = previewText || "No conversations were extracted.";
  }
}

// Bridge to content script
async function runInActiveTab(fnName, args = {}) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https:\/\/www\.linkedin\.com\/messaging/.test(tab.url || "")) {
    throw new Error("Open linkedin.com/messaging in the active tab first.");
  }
  return chrome.tabs.sendMessage(tab.id, { __LIX__: true, fn: fnName, args });
}

// Scan
scanBtn.addEventListener("click", async () => {
  setStatus("Scanning… (auto-scrolling the list)");
  summaryEl.textContent = "";
  setPreview("Scanning..."); // <-- Clear preview
  exportBtn.disabled = true;
  exportConvosBtn.disabled = true;

  try {
    const maxScrolls = Math.max(1, Math.min(200, Number(maxScrollsEl.value) || 60));
    await runInActiveTab("autoScroll", { maxScrolls, pauseMs: 700 });

    setStatus("Parsing conversations…");
    lastScan = await runInActiveTab("extractConversations", {});
    setStatus("Done.");
    setSummary(lastScan);
    setPreview(JSON.stringify(lastScan, null, 2)); // <-- Show JSON for this one

    const hasRows = lastScan.length > 0;
    exportBtn.disabled = !hasRows;
    exportConvosBtn.disabled = !hasRows;
    triageBtn.disabled = !hasRows;
  } catch (e) {
    const errorMsg = e.message || String(e);
    setStatus(errorMsg);
    setPreview(errorMsg); // <-- Show error in preview
    exportBtn.disabled = true;
    exportConvosBtn.disabled = true;
    triageBtn.disabled = true;
  }
});

// Triage
function renderTriagePreview(rows) {
  const grouped = {};
  for (const r of rows) {
    const cat = r.triage?.category || "(untriaged)";
    (grouped[cat] ||= []).push(r);
  }
  const priorityOrder = { High: 0, Medium: 1, Low: 2 };
  const lines = [];
  for (const cat of Object.keys(grouped).sort()) {
    lines.push(`=== ${cat} (${grouped[cat].length}) ===`);
    const sorted = grouped[cat].sort(
      (a, b) => (priorityOrder[a.triage?.priority] ?? 9) - (priorityOrder[b.triage?.priority] ?? 9),
    );
    for (const r of sorted) {
      const p = r.triage?.priority || "-";
      const s = r.triage?.summary || (r.triageError ? `ERROR: ${r.triageError}` : "");
      const a = r.triage?.suggested_action || "";
      lines.push(`[${p}] ${r.name}`);
      if (s) lines.push(`  ${s}`);
      if (a) lines.push(`  → ${a}`);
    }
    lines.push("");
  }
  previewArea.value = lines.join("\n");
}

async function downloadConversationsCsv(logs) {
  const header = ["Thread Name", "Thread URL", "Conversation", "AI Draft Reply"];
  const csvCellMapper = (v) => {
    const s = (v ?? "").toString().replace(/"/g, '""');
    return /[",\n]/.test(s) ? `"${s}"` : s;
  };
  const lines = [header.join(",")];
  for (const t of logs) {
    lines.push([
      t.name || "",
      t.threadUrl || "",
      t.conversationString || "",
      t.draft || "",
    ].map(csvCellMapper).join(","));
  }
  const csv = lines.join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  await chrome.downloads.download({
    url,
    filename: `linkedin-conversations-${new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')}.csv`,
    saveAs: true,
  });
}

function renderDraftsPreview(logs) {
  const lines = [];
  for (const t of logs) {
    lines.push("==================================");
    lines.push(`THREAD: ${t.name || "(unknown)"}`);
    if (t.threadUrl) lines.push(`URL: ${t.threadUrl}`);
    lines.push("==================================");
    if (t.draft) {
      lines.push("SUGGESTED REPLY:");
      lines.push(t.draft);
    } else if (t.draftError) {
      lines.push(`DRAFT ERROR: ${t.draftError}`);
    } else {
      lines.push("(no draft yet)");
    }
    lines.push("");
  }
  previewArea.value = lines.join("\n");
}

draftRepliesBtn.addEventListener("click", async () => {
  try {
    if (!lastLogs.length) throw new Error("No conversations. Run Export Conversations first.");
    if (!settings.apiKey) throw new Error("Add your Anthropic API key in AI Settings first.");

    draftRepliesBtn.disabled = true;
    setPreview("Drafting replies with Claude…");
    setStatus(`Drafting 0/${lastLogs.length}…`);

    // Reuse mapWithConcurrency semantics via LIX_AI.triageAll? We need a per-thread call — reimplement inline.
    let done = 0, failed = 0;
    const concurrency = Math.max(1, Math.min(10, settings.concurrency || 5));
    let nextIdx = 0;

    async function runOne() {
      while (true) {
        const i = nextIdx++;
        if (i >= lastLogs.length) return;
        const t = lastLogs[i];
        try {
          t.draft = await window.LIX_AI.draftReply({
            apiKey: settings.apiKey,
            model: settings.model,
            thread: t,
            persona: settings.persona,
          });
        } catch (e) {
          t.draftError = e.message || String(e);
          failed++;
        }
        done++;
        setStatus(`Drafting ${done}/${lastLogs.length}…`);
      }
    }
    await Promise.all(
      new Array(Math.min(concurrency, lastLogs.length)).fill(0).map(runOne),
    );

    renderDraftsPreview(lastLogs);
    await downloadConversationsCsv(lastLogs);
    setStatus(failed
      ? `Drafts complete (${failed}/${lastLogs.length} failed). CSV with drafts saved.`
      : "Drafts complete. CSV with drafts saved.");
  } catch (e) {
    const errorMsg = e.message || String(e);
    setStatus(errorMsg);
    setPreview(errorMsg);
  } finally {
    draftRepliesBtn.disabled = lastLogs.length === 0;
  }
});

triageBtn.addEventListener("click", async () => {
  try {
    if (!lastScan.length) throw new Error("Nothing scanned. Run Scan first.");
    if (!settings.apiKey) throw new Error("Add your Anthropic API key in AI Settings first.");

    triageBtn.disabled = true;
    setPreview("Triaging with Claude…");
    setStatus(`Triaging 0/${lastScan.length}…`);

    const results = await window.LIX_AI.triageAll({
      apiKey: settings.apiKey,
      model: settings.model,
      threads: lastScan,
      concurrency: settings.concurrency,
      onProgress: (done, total) => setStatus(`Triaging ${done}/${total}…`),
    });

    let failed = 0;
    lastScan.forEach((row, i) => {
      const r = results[i];
      if (r?.ok) row.triage = r.value;
      else { row.triageError = r?.error || "Unknown error"; failed++; }
    });

    renderTriagePreview(lastScan);
    setStatus(failed ? `Triage complete. ${failed}/${lastScan.length} failed.` : "Triage complete.");
  } catch (e) {
    const errorMsg = e.message || String(e);
    setStatus(errorMsg);
    setPreview(errorMsg);
  } finally {
    triageBtn.disabled = !lastScan.length;
  }
});

// Export CSV (threads)
exportBtn.addEventListener("click", async () => {
  try {
    if (!lastScan.length) throw new Error("Nothing to export. Run Scan first.");

    exportBtn.disabled = true;
    setStatus("Building threads CSV…");

    const header = [
      "Name",
      "Status",
      "Unread",
      "Last Message Snippet",
      "Last Message Date ISO",
      "Last Message Time Label",
      "Thread URL",
      "Profile URL",
      "AI Category",
      "AI Priority",
      "AI Summary",
      "AI Suggested Action"
    ];
    const lines = [header.join(",")];

    for (const row of lastScan) {
      const t = row.triage || {};
      const cells = [
        row.name,
        row.status,
        row.unread ? "Yes" : "No",
        row.snippet,
        row.dateISO || "",
        row.timeLabel || "",
        row.threadUrl || "",
        row.profileUrl || "",
        t.category || "",
        t.priority || "",
        t.summary || "",
        t.suggested_action || ""
      ].map(v => {
        const s = (v ?? "").toString().replace(/"/g, '""').replace(/\r?\n/g, " ");
        return /[",]/.test(s) ? `"${s}"` : s;
      });
      lines.push(cells.join(","));
    }

    const csv = lines.join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);

    await chrome.downloads.download({
      url,
      filename: `linkedin-inbox-${new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')}.csv`,
      saveAs: true
    });

    setStatus("Threads CSV saved.");
  } catch (e) {
    const errorMsg = e.message || String(e);
    setStatus(errorMsg);
    setPreview(errorMsg); // <-- Show error in preview
  } finally {
    exportBtn.disabled = false;
  }
});

// ==============================================================================
// === THIS IS THE MAINLY UPDATED FUNCTION ======================================
// ==============================================================================
exportConvosBtn.addEventListener("click", async () => {
  try {
    if (!lastScan.length) throw new Error("Nothing scanned. Run Scan first.");

    exportConvosBtn.disabled = true;
    const maxThreads = Math.max(1, Math.min(500, Number(maxThreadsEl.value) || 50));
    const perThreadLimit = Math.max(1, Math.min(500, Number(perThreadLimitEl.value) || 100));

    setStatus("Opening read threads and extracting messages…");
    setPreview("Starting conversation export...\nThis will take time.\nCheck the LinkedIn tab and the F12 Console to see it working."); // <-- Set status

    const logs = await runInActiveTab("extractConversationLogs", {
      maxThreads,
      perThreadLimit
    });

    lastLogs = Array.isArray(logs) ? logs : [];
    draftRepliesBtn.disabled = lastLogs.length === 0;

    // Update preview with formatted string
    setPreview(logs);
    setStatus("Extraction complete. Building CSV...");

    if (!lastLogs.length) {
        throw new Error("Scrape finished, but 0 messages were found. Check console logs.");
    }

    await downloadConversationsCsv(lastLogs);
    setStatus("Conversations CSV saved (unread threads were skipped).");
  } catch (e) {
    const errorMsg = e.message || String(e);
    setStatus(errorMsg);
    setPreview(errorMsg); // <-- Show error in preview
  } finally {
    exportConvosBtn.disabled = false;
  }
});