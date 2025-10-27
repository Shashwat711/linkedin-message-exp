// popup.js

const scanBtn = document.getElementById("scanBtn");
const exportBtn = document.getElementById("exportBtn");
const exportConvosBtn = document.getElementById("exportConvosBtn");
const statusEl = document.getElementById("status");
const summaryEl = document.getElementById("summary");
const maxScrollsEl = document.getElementById("maxScrolls");
const maxThreadsEl = document.getElementById("maxThreads");
const perThreadLimitEl = document.getElementById("perThreadLimit");
const previewArea = document.getElementById("previewArea"); // <-- Get the new textarea

let lastScan = [];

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
  // First, try to find any LinkedIn messaging tab across all windows
  const allTabs = await chrome.tabs.query({});
  const linkedInTab = allTabs.find(tab => 
    /^https:\/\/www\.linkedin\.com\/messaging/.test(tab.url || "")
  );
  
  if (!linkedInTab) {
    throw new Error("Open linkedin.com/messaging in a tab first.");
  }
  
  // Focus the LinkedIn tab so user can see what's happening
  await chrome.windows.update(linkedInTab.windowId, { focused: true });
  await chrome.tabs.update(linkedInTab.id, { active: true });
  
  return chrome.tabs.sendMessage(linkedInTab.id, { __LIX__: true, fn: fnName, args });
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
  } catch (e) {
    const errorMsg = e.message || String(e);
    setStatus(errorMsg);
    setPreview(errorMsg); // <-- Show error in preview
    exportBtn.disabled = true;
    exportConvosBtn.disabled = true;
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
      "Profile URL"
    ];
    const lines = [header.join(",")];

    for (const row of lastScan) {
      const cells = [
        row.name,
        row.status,
        row.unread ? "Yes" : "No",
        row.snippet,
        row.dateISO || "",
        row.timeLabel || "",
        row.threadUrl || "",
        row.profileUrl || ""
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

    // Update preview with formatted string
    setPreview(logs); 
    setStatus("Extraction complete. Building CSV...");

    // New 3-column header
    const header = [
      "Thread Name",
      "Thread URL",
      "Conversation"
    ];
    const lines = [header.join(",")];

    // New CSV cell formatter that PRESERVES newlines
    const csvCellMapper = (v) => {
        const s = (v ?? "").toString().replace(/"/g, '""'); // Double-up internal quotes
        // Wrap in quotes if it contains a comma, newline, or quote
        if (/[",\n]/.test(s)) {
            return `"${s}"`;
        }
        return s;
    };

    for (const t of (logs || [])) {
        const cells = [
          t.name || "",
          t.threadUrl || "",
          t.conversationString || "" // The new single string
        ].map(csvCellMapper); // Use the new mapper
        lines.push(cells.join(","));
    }

    // Check if we only have a header
    if (lines.length <= 1) {
        throw new Error("Scrape finished, but 0 messages were found. Check console logs.");
    }

    const csv = lines.join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    await chrome.downloads.download({
      url,
      filename: `linkedin-conversations-${new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')}.csv`,
      saveAs: true
    });

    setStatus("Conversations CSV saved (unread threads were skipped).");
  } catch (e) {
    const errorMsg = e.message || String(e);
    setStatus(errorMsg);
    setPreview(errorMsg); // <-- Show error in preview
  } finally {
    exportConvosBtn.disabled = false;
  }
});