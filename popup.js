// popup.js

const scanBtn = document.getElementById("scanBtn");
const exportBtn = document.getElementById("exportBtn");
const statusEl = document.getElementById("status");
const summaryEl = document.getElementById("summary");
const maxScrollsEl = document.getElementById("maxScrolls");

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
  exportBtn.disabled = true;

  try {
    const maxScrolls = Math.max(1, Math.min(200, Number(maxScrollsEl.value) || 60));
    await runInActiveTab("autoScroll", { maxScrolls, pauseMs: 700 });

    setStatus("Parsing conversations…");
    lastScan = await runInActiveTab("extractConversations", {});
    setStatus("Done.");
    setSummary(lastScan);
    exportBtn.disabled = lastScan.length === 0;
  } catch (e) {
    setStatus(e.message || String(e));
    exportBtn.disabled = true;
  }
});

// Export CSV
exportBtn.addEventListener("click", async () => {
  try {
    if (!lastScan.length) throw new Error("Nothing to export. Run Scan first.");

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
        row.url || "",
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

    setStatus("CSV saved.");
  } catch (e) {
    setStatus(e.message || String(e));
  }
});
