// popup.js

// Wait for DOM to be fully loaded
document.addEventListener('DOMContentLoaded', function() {
	
const scanBtn = document.getElementById("scanBtn");
const exportBtn = document.getElementById("exportBtn");
const exportConvosBtn = document.getElementById("exportConvosBtn");
const openLinkedInBtn = document.getElementById("openLinkedInBtn");
const statusEl = document.getElementById("status");
const summaryEl = document.getElementById("summary");
const maxScrollsEl = document.getElementById("maxScrolls");
const maxProfilesEl = document.getElementById("maxProfiles");
const perThreadLimitEl = document.getElementById("perThreadLimit");
const previewArea = document.getElementById("previewArea");

let lastScan = [];

// Open LinkedIn messaging page
openLinkedInBtn.addEventListener("click", () => {
	chrome.tabs.create({ url: "https://www.linkedin.com/messaging/" });
});

// UI helpers
function setStatus(msg) {
	statusEl.textContent = msg || "";
}
function setSummary(data) {
	if (!data?.length) {
		summaryEl.textContent = "";
		return;
	}
	const followUp = data.filter((d) => d.status === "Need to follow up").length;
	const needReply = data.filter((d) => d.status === "Need to reply").length;
	const unread = data.filter((d) => d.status === "Unread").length;
	summaryEl.textContent = `Threads: ${data.length} • Need to follow up: ${followUp} • Need to reply: ${needReply} • Unread: ${unread}`;
}

function setPreview(data) {
	if (typeof data === "string") {
		previewArea.value = data;
	} else {
		previewArea.value = JSON.stringify(data, null, 2);
	}
}

// Bridge to content script
async function runInActiveTab(fnName, args = {}) {
	const allTabs = await chrome.tabs.query({});
	const linkedInTab = allTabs.find((tab) => /^https:\/\/www\.linkedin\.com\/messaging/.test(tab.url || ""));

	if (!linkedInTab) {
		throw new Error("Open linkedin.com/messaging in a tab first.");
	}

	// Focus the LinkedIn tab so user can see what's happening
	await chrome.tabs.update(linkedInTab.id, { active: true });

	return chrome.tabs.sendMessage(linkedInTab.id, { __LIX__: true, fn: fnName, args });
}

// Scan
scanBtn.addEventListener("click", async () => {
	setStatus("Scanning… (auto-scrolling the list)");
	summaryEl.textContent = "";
	setPreview("Scanning...");
	exportBtn.disabled = true;
	exportConvosBtn.disabled = true;

	try {
		const maxScrolls = Math.max(1, Math.min(200, Number(maxScrollsEl.value) || 60));
		await runInActiveTab("autoScroll", { maxScrolls, pauseMs: 700 });

		setStatus("Parsing conversations…");
		lastScan = await runInActiveTab("extractConversations", {});
		setStatus("Done.");
		setSummary(lastScan);
		setPreview(lastScan);

		const hasRows = lastScan.length > 0;
		exportBtn.disabled = !hasRows;
		exportConvosBtn.disabled = !hasRows;
	} catch (e) {
		const errorMsg = e.message || String(e);
		setStatus(errorMsg);
		setPreview(errorMsg);
		exportBtn.disabled = true;
		exportConvosBtn.disabled = true;
	}
});

// Export CSV (basic - no conversations)
exportBtn.addEventListener("click", async () => {
	try {
		if (!lastScan.length) throw new Error("Nothing to export. Run Scan first.");

		exportBtn.disabled = true;
		setStatus("Building basic CSV…");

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

		const csvCellMapper = (v) => {
			const s = (v ?? "").toString().replace(/"/g, '""').replace(/\r?\n/g, " ");
			return /[",]/.test(s) ? `"${s}"` : s;
		};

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
			].map(csvCellMapper);
			
			lines.push(cells.join(","));
		}

		const csv = lines.join("\n");
		const blob = new Blob([csv], { type: "text/csv" });
		const url = URL.createObjectURL(blob);

		await chrome.downloads.download({
			url,
			filename: `linkedin-inbox-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`,
			saveAs: true,
		});

		setStatus("Basic CSV saved.");
	} catch (e) {
		const errorMsg = e.message || String(e);
		setStatus(errorMsg);
		setPreview(errorMsg);
	} finally {
		exportBtn.disabled = false;
	}
});

// Export CSV with Conversations
exportConvosBtn.addEventListener("click", async () => {
	try {
		if (!lastScan.length) throw new Error("Nothing to export. Run Scan first.");

		exportConvosBtn.disabled = true;
		const maxProfiles = Math.max(0, Math.min(500, Number(maxProfilesEl.value) || 0));
		const perThreadLimit = Math.max(1, Math.min(500, Number(perThreadLimitEl.value) || 100));

		// Include ALL threads (both read and unread)
		const totalThreads = lastScan.length;
		const profilesToScrape = maxProfiles === 0 ? totalThreads : Math.min(maxProfiles, totalThreads);

		setStatus(`Extracting conversations from ${profilesToScrape} profiles (including unread)...`);
		setPreview("Starting conversation export...\nThis will take time.\nCheck the LinkedIn tab and the F12 Console to see it working.");

		// Get complete data for each thread (metadata + conversation together)
		const completeThreadData = await runInActiveTab("extractConversationLogs", {
			maxThreads: profilesToScrape,
			perThreadLimit,
		});

		console.log("[POPUP] Received complete thread data:", completeThreadData);
		console.log("[POPUP] Data type:", typeof completeThreadData);
		console.log("[POPUP] Is array:", Array.isArray(completeThreadData));
		console.log("[POPUP] Number of threads:", Array.isArray(completeThreadData) ? completeThreadData.length : 0);

		setStatus("Building CSV with complete data...");

		// Handle if data is not an array
		const threadsArray = Array.isArray(completeThreadData) ? completeThreadData : [];
		
		if (threadsArray.length === 0) {
			throw new Error("No conversation data was extracted. Please try again.");
		}

		// CSV Header with all columns including Profile URL and Conversation
		const header = [
			"Name",
			"Status",
			"Unread",
			"Last Message Snippet",
			"Last Message Date ISO",
			"Last Message Time Label",
			"Thread URL",
			"Profile URL",
			"Conversation"
		];
		const lines = [header.join(",")];

		// CSV cell formatter that PRESERVES newlines
		const csvCellMapper = (v) => {
			const s = (v ?? "").toString().replace(/"/g, '""');
			if (/[",\n]/.test(s)) {
				return `"${s}"`;
			}
			return s;
		};

		// Use the complete data directly - no merging needed!
		for (const thread of threadsArray) {
			console.log("[POPUP] Processing thread:", thread.name, 
				"\n  Status:", thread.status,
				"\n  Unread:", thread.unread,
				"\n  ThreadURL:", thread.threadUrl,
				"\n  ProfileURL:", thread.profileUrl,
				"\n  Conversation length:", thread.conversationString?.length || 0);
			
			const cells = [
				thread.name || "",
				thread.status || "",
				thread.unread ? "Yes" : "No",
				thread.snippet || "",
				thread.dateISO || "",
				thread.timeLabel || "",
				thread.threadUrl || "",
				thread.profileUrl || "",
				thread.conversationString || ""
			].map(csvCellMapper);
			
			lines.push(cells.join(","));
		}

		console.log("[POPUP] Total CSV lines:", lines.length);
		console.log("[POPUP] Total threads with conversations:", threadsArray.length);

		const csv = lines.join("\n");
		console.log("[POPUP] CSV size:", csv.length, "characters");
		console.log("[POPUP] First 500 chars of CSV:", csv.substring(0, 500));
		
		const blob = new Blob([csv], { type: "text/csv" });
		const url = URL.createObjectURL(blob);

		const downloadId = await chrome.downloads.download({
			url,
			filename: `linkedin-inbox-full-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`,
			saveAs: true,
		});

		console.log("[POPUP] Download initiated with ID:", downloadId);

		// Count read vs unread and conversations extracted
		const unreadCount = threadsArray.filter(t => t.unread).length;
		const readCount = threadsArray.length - unreadCount;
		const withConversations = threadsArray.filter(t => t.conversationString && t.conversationString.length > 0).length;

		setStatus(`CSV saved with ${threadsArray.length} threads (${withConversations} with conversations)!`);
		setPreview(`Successfully exported ${threadsArray.length} threads.\n\n✓ Read (with conversations): ${readCount}\n✓ Unread (metadata only): ${unreadCount}\n\nEach row includes:\n- Name, Status, Unread flag\n- Last message snippet & date\n- Thread URL${readCount > 0 ? ' & Profile URL' : ''}\n- Full conversation (read threads only)\n\nCSV Size: ${csv.length} characters`);
	} catch (e) {
		const errorMsg = e.message || String(e);
		setStatus(errorMsg);
		setPreview(errorMsg);
	} finally {
		exportConvosBtn.disabled = false;
	}
});

}); // End of DOMContentLoaded
