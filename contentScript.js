// contentScript.js
// Works on https://www.linkedin.com/messaging/*
//
// Fixes:
// - Scrape ONLY the active thread's message list
// - Verify opened thread header matches the card name (prevents cross-thread bleed)
// - Refresh threadUrl after opening
// - Skip unread threads
// - FIX: Grab Thread Name from active header, not card
// - FIX: Improve ISO date parsing
// - Format entire conversation into a single string
// - FIX: Add 1.5s delay after click to prevent race condition
// - FIX: More robust getActiveThreadHeaderName selector
// - FINAL FIX 3: Smarter waitForThreadOpen logic to handle lingering headers

console.log("[LIX] LinkedIn Inbox Exporter content script loaded.");

//////////////////////////
// Click-blocking during list autoscroll
//////////////////////////
let blockThreadClicks = false;
const LINK_SELECTOR =
	'a[href*="/messaging/thread/"], a[data-control-name="conversation_card"], div.msg-conversation-listitem__link';

function isThreadLink(el) {
	return el && el.closest && el.closest(LINK_SELECTOR);
}

function interceptEvent(e) {
	if (!blockThreadClicks) return;
	if (isThreadLink(e.target)) {
		e.preventDefault();
		e.stopImmediatePropagation();
		e.stopPropagation();
	}
}
["click", "auxclick", "mousedown", "mouseup", "pointerdown", "pointerup"].forEach((ev) =>
	document.addEventListener(ev, interceptEvent, true)
);
document.addEventListener(
	"keydown",
	(e) => {
		if (!blockThreadClicks) return;
		if (e.key === "Enter" && isThreadLink(document.activeElement)) {
			e.preventDefault();
			e.stopImmediatePropagation();
			e.stopPropagation();
		}
	},
	true
);

//////////////////////////
// Helpers
//////////////////////////
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

function findListContainer() {
	const candidates = [
		"div.msg-conversations-container__conversations-list",
		"div.scaffold-layout__list-detail-inner",
		"div.msg-app__conversations",
		'div[role="list"]',
		"div.msg-conversations-container",
	];
	for (const sel of candidates) {
		const el = document.querySelector(sel);
		if (el && el.scrollHeight > el.clientHeight) return el;
	}
	return document.scrollingElement || document.body;
}

async function autoScroll({ maxScrolls = 60, pauseMs = 700 } = {}) {
	console.log("[LIX] Starting autoScroll...");
	const box = findListContainer();
	let lastHeight = -1,
		sameCount = 0;
	blockThreadClicks = true;
	try {
		for (let i = 0; i < maxScrolls; i++) {
			box.scrollTop = box.scrollHeight;
			await sleep(pauseMs);
			const h = box.scrollHeight;
			if (h === lastHeight) {
				sameCount++;
				if (sameCount >= 3) break;
			} else {
				sameCount = 0;
				lastHeight = h;
			}
		}
	} finally {
		blockThreadClicks = false;
	}
	console.log("[LIX] autoScroll finished.");
}

function textFrom(node, selectors) {
	for (const sel of selectors) {
		const el = node.querySelector(sel);
		// Use innerText to respect newlines from <p> tags
		// For header name, trim extra spaces which might include badge text.
		const txt = el && el.innerText && el.innerText.replace(/\s+/g, " ").trim();
		if (txt) return txt;
	}
	return "";
}

function attrFrom(node, selectors, attr) {
	for (const sel of selectors) {
		const el = node.querySelector(sel);
		const val = el?.getAttribute?.(attr);
		if (val) return val;
	}
	return "";
}

function getProfileUrls(node) {
	const urls = new Set();
	node.querySelectorAll("a[href]").forEach((a) => {
		let href = a.getAttribute("href") || "";
		if (!href) return;
		if (href.startsWith("/")) href = `https://www.linkedin.com${href}`;
		if (/linkedin\.com\/in\/[^/?#]+/i.test(href) || /\/in\/[^/?#]+/i.test(href)) {
			href = href
				.replace(/^https?:\/\/(www\.)?linkedin\.com/, "https://www.linkedin.com")
				.replace(/([?#].*)$/, "");
			urls.add(href);
		}
	});
	return [...urls];
}

// --- Name ---
function getName(node) {
	const name = textFrom(node, [
		".msg-conversation-listitem__participant-names", // From user's HTML
		".msg-conversation-card__participant-names",
		"span[title].msg-conversation-card__participants",
		"h3",
	]);
	if (name) return name;
	const link = node.querySelector(LINK_SELECTOR);
	const aria = link?.getAttribute?.("aria-label") || "";
	const first = aria.split(",")[0]?.trim();
	return first || "";
}

// --- Snippet ---
function getSnippet(node) {
	let snip = textFrom(node, ["p.msg-conversation-card__message-snippet"]); // From user's HTML
	if (snip) return snip.replace(/\s+/g, " ").trim();

	snip = textFrom(node, [
		".msg-conversation-card__message-snippet-body",
		".msg-conversation-listitem__message-snippet-body",
		".msg-s-message-list__event > p",
		"[data-test-conversation-message-snippet]",
	]);
	if (snip) return snip.replace(/\s+/g, " ").trim();

	const link = node.querySelector(LINK_SELECTOR);
	const aria = link?.getAttribute?.("aria-label") || "";
	const parts = aria
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	if (parts.length >= 2) {
		const candidate = parts.find((p, i) => i > 0 && p.includes(":")) || parts[1];
		if (candidate) return candidate.replace(/\s+/g, " ").trim();
	}
	return "";
}

// --- Unread detection ---
function isUnread(node) {
	const badge = node.querySelector(
		'[class*="badge"]:not([aria-hidden="true"]), [data-test-badge], [data-test-artdeco-badge]'
	);
	const badgeText = badge?.textContent?.trim();
	if (badgeText && /\d+/.test(badgeText)) return true;

	// Check for bold text on the name, which indicates unread
	const nameEl = node.querySelector("h3.msg-conversation-card__participant-names");
	if (nameEl && (nameEl.className || "").includes("t-bold")) return true;

	const unreadClassHints = [
		"msg-conversation-listitem--unread",
		"msg-conversation-card--unread",
		"unread",
		// "t-bold" // Removed generic t-bold, as it can be on snippets
	];
	if (unreadClassHints.some((c) => (node.className || "").toLowerCase().includes(c))) return true;

	const link = node.querySelector(LINK_SELECTOR);
	const aria = link?.getAttribute?.("aria-label") || "";
	if (/\bunread\b/i.test(aria)) return true;

	if (node.querySelector('[aria-label*="unread" i]')) return true;

	return false;
}

// --- Time ---
function getTimeLabel(node) {
	return textFrom(node, [
		".msg-conversation-listitem__time-stamp", // From user's HTML
		".msg-conversation-card__time",
		"time",
	]);
}
function getTimeISO(node, timeLabel) {
	const t = node.querySelector("time");
	const raw = t?.getAttribute?.("datetime");
	if (raw) {
		const d = new Date(raw);
		if (!Number.isNaN(d.getTime())) return d.toISOString();
	}

	const now = new Date();
	const label = (timeLabel || "").trim();
	if (!label) return "";

	// Try to parse "1:50 PM"
	const timeOnly = label.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
	if (timeOnly) {
		let [, hh, mm, ampm] = timeOnly;
		let H = parseInt(hh, 10);
		const M = parseInt(mm, 10);
		if (/PM/i.test(ampm) && H !== 12) H += 12;
		if (/AM/i.test(ampm) && H === 12) H = 0;
		return new Date(now.getFullYear(), now.getMonth(), now.getDate(), H, M, 0, 0).toISOString();
	}

	// Try to parse "Yesterday"
	if (/^yesterday$/i.test(label)) {
		const d = new Date(now);
		d.setDate(d.getDate() - 1);
		d.setHours(12, 0, 0, 0);
		return d.toISOString();
	}

	// Try to parse "Oct 25" or "Jun 3"
	const md = Date.parse(`${label} ${now.getFullYear()}`);
	if (!Number.isNaN(md)) {
		const d = new Date(md);
		// If date is in the future, assume it was last year
		if (d.getTime() > now.getTime()) d.setFullYear(d.getFullYear() - 1);
		d.setHours(12, 0, 0, 0);
		return d.toISOString();
	}

	// Final attempt to parse whatever is left
	const any = Date.parse(label);
	if (!Number.isNaN(any)) return new Date(any).toISOString();

	return "";
}

//////////////////////////
// Thread list parsing
//////////////////////////
function getConversationCardNodes() {
	const selectors = [
		"div.msg-conversation-listitem__link", // From user's HTML
		"li.msg-conversation-listitem", // Legacy fallback
		'div[data-control-name="conversation_card"]', // Legacy fallback
		"a.msg-conversation-listitem__link", // Legacy fallback
	];
	const found = new Set();
	selectors.forEach((sel) => {
		document.querySelectorAll(sel).forEach((n) => found.add(n.closest("li") || n));
	});
	return Array.from(found).filter(Boolean);
}

function parseCard(node) {
	const name = getName(node);
	const snippet = getSnippet(node);
	const timeLabel = getTimeLabel(node);
	const dateISO = getTimeISO(node, timeLabel);

	// Thread URL (from the list card) - THIS WILL LIKELY FAIL NOW
	let threadUrl = attrFrom(
		node,
		[
			"a.msg-conversation-listitem__link",
			'a[data-control-name="conversation_card"]',
			'a[href*="/messaging/thread/"]',
		],
		"href"
	);
	if (threadUrl && threadUrl.startsWith("/")) threadUrl = `https://www.linkedin.com${threadUrl}`;

	// Profile URLs - THIS WILL LIKELY FAIL NOW
	const profileUrls = getProfileUrls(node);
	const profileUrl = profileUrls[0] || "";

	const unread = isUnread(node);

	const lowered = (snippet || "").toLowerCase();
	const youPrefix =
		lowered.startsWith("you:") ||
		lowered.startsWith("you •") ||
		lowered.startsWith("you –") ||
		lowered.startsWith("you -");

	let status;
	if (unread) status = "Unread";
	else if (youPrefix) status = "Need to follow up";
	else status = "Need to reply";

	return { name, snippet, timeLabel, dateISO, threadUrl, profileUrl, profileUrls, unread, status };
}

function extractConversations() {
	console.log("[LIX] extractConversations() called.");
	const nodes = getConversationCardNodes();
	const rows = nodes.map(parseCard).filter((r) => r.name || r.snippet || r.threadUrl);
	const seen = new Set(),
		unique = [];
	for (const r of rows) {
		const key = r.threadUrl || `${r.name}|${r.timeLabel}|${(r.snippet || "").slice(0, 24)}`;
		if (!seen.has(key)) {
			seen.add(key);
			unique.push(r);
		}
	}
	console.log(`[LIX] Extracted ${unique.length} conversation cards.`);
	return unique;
}

//////////////////////////
// Conversation scraping (READ threads only)
//////////////////////////

// Strict: only the active conversation list (prevents grabbing previews/templates)
function findActiveConversationList() {
	const selectors = [
		// --- NEW SELECTORS (Based on user's HTML child class `msg-s-message-list__event`) ---
		'ul[class*="msg-s-message-list"]', // Best guess
		'div[class*="msg-s-message-list"]', // Fallback guess

		// --- OLD SELECTOR ---
		'div[data-test-conversation-list][role="list"]',
	];

	for (const sel of selectors) {
		const el = document.querySelector(sel);
		if (el) return el; // Return the first one that matches
	}
	return null;
}

// Header title for the opened thread (used to verify we're in the correct thread)
function getActiveThreadHeaderName() {
	// Try multiple selectors in order of specificity
	const selectors = [
		// Most specific: the h2 title in the conversation header
		"aside.msg-overlay-conversation-bubble h2.msg-entity-lockup__entity-title",
		'section[aria-labelledby="thread-detail-jump-target"] h2',

		// Profile link in the header
		'div.msg-entity-lockup__entity-title a[href*="/in/"]',
		'div.artdeco-entity-lockup__title a[href*="/in/"]',

		// Span with truncate class
		"div.msg-entity-lockup__entity-title span.truncate",
		"div.artdeco-entity-lockup__title a > span.truncate",
		"h2.msg-entity-lockup__entity-title",

		// Fallback selectors
		"[data-test-conversation-header-name]",
		"span[data-test-entity-name]",
		'h3[class*="thread-details__name"]',
		'span[class*="msg-thread-header__name"]',
		"header [data-test-conversation-header] h2 > span[aria-label]",
		"header h2#thread-details-header",
		"header h2.t-16.t-black.t-normal",
		"header h2",
		"[data-test-conversation-header__recipients]",
		".msg-thread__participants",
		"header .msg-conversation-details__entity-info h2",
	];

	for (const sel of selectors) {
		const el = document.querySelector(sel);
		if (el) {
			const text = (el.innerText || el.textContent || "").trim();
			// Skip if it's a notification count or badge
			if (text && !/^\d+\s*notification/i.test(text) && text.length > 2) {
				console.log(`[LIX] Found header name using selector "${sel}": "${text}"`);
				// Clean up potential extra text from badges, connection degree etc.
				const cleaned = text
					.replace(/·\s*(1st|2nd|3rd)\b/g, "")
					.replace(/\s+/g, " ")
					.trim();
				return cleaned;
			}
		}
	}

	console.warn("[LIX] Could not find thread header name with any selector");
	return "";
}

function getMessageNodes(listEl) {
	// Messages are list children; keep it strict to this list element only
	// This is now looking for the <li> elements from your HTML
	return Array.from(listEl.querySelectorAll("li.msg-s-message-list__event") || []);
}

function getMessageSender(node) {
	const klass = (node.className || "").toLowerCase();

	// This is the new best way: check for 'msg-s-event-listitem--other'
	if (klass.includes("msg-s-event-listitem--other")) return "Them"; // 'Them'
	// Check specifically for the 'self' class which might be more reliable than 'outgoing'
	if (klass.includes("msg-s-event-listitem--self")) return "You"; // 'You'
	// Also check for 'outgoing' just in case
	if (klass.includes("outgoing")) return "You";

	// Fallback name extraction (might still be needed for group chats?)
	const name = textFrom(node, [
		".msg-s-message-group__name",
		'[data-control-name="view_profile_from_message"]',
		'a[href*="/in/"]',
	]);
	// Don't return your own name if it matches the fallback
	// Get current user's name (might need a better way later)
	const myName = document.querySelector(".profile-rail-card__actor-link")?.textContent?.trim();
	if (name && name !== myName) return name;
	if (name && name === myName) return "You"; // If it finds your name, call it 'You'

	const vh = textFrom(node, [".visually-hidden"]);
	if (/^you\b/i.test(vh)) return "You";

	const aria = node.getAttribute?.("aria-label") || "";
	if (/^you:/i.test(aria)) return "You";

	// If no specific indicator found, but it wasn't 'Them', assume 'You' (less likely)
	// Or return '' if unsure. Let's return '' to be safe.
	return "";
}

function getMessageText(node) {
	const msgText = textFrom(node, [
		// --- NEW SELECTOR (Confirmed from your HTML) ---
		"p.msg-s-event-listitem__body",

		// --- OLD SELECTORS (Kept as fallbacks) ---
		".msg-s-message-list__event-content p",
		".msg-s-event-listitem__body p", // This one was wrong, but kept
		".msg-s-message-group__message p",
		"p",
	]);

	// Also grab text from shared links/videos
	const videoTitle = textFrom(node, [".update-components-external-video__description-headline"]);
	const videoSource = textFrom(node, [".update-components-external-video__description-byline-ellipsis"]);

	// Grab text from attached files
	const attachmentFilename = textFrom(node, [".ui-attachment__filename"]);
	const attachmentFilesize = textFrom(node, [".ui-attachment__filesize"]);

	let combinedText = msgText || "";
	if (videoTitle) {
		combinedText += `\n[Shared Video: ${videoTitle} (${videoSource || ""})]`;
	}
	if (attachmentFilename) {
		combinedText += `\n[Attached File: ${attachmentFilename} (${attachmentFilesize || ""})]`;
	}

	return combinedText.trim();
}

function getMessageTimeLabel(node) {
	// This selector is confirmed working from your HTML:
	return textFrom(node, [".msg-s-message-group__timestamp", "time", ".msg-s-event-listitem__time-stamp"]);
}

let currentDateLabel = ""; // Store the date label (e.g., "Jun 3")

function getMessageISO(node, timeLabel) {
	// Check for a full date label on the node itself (e.g. "Jun 3")
	const dateHeading = textFrom(node, ["time.msg-s-message-list__time-heading"]);
	if (dateHeading) {
		currentDateLabel = dateHeading; // Update the current date
	}

	const t = node.querySelector("time.msg-s-message-group__timestamp"); // Target the correct time element
	const raw = t?.getAttribute?.("datetime"); // Check if datetime is present THERE
	if (raw) {
		const d = new Date(raw);
		if (!Number.isNaN(d.getTime())) return d.toISOString();
	}

	// --- Fallback parsing ---
	const now = new Date();
	const label = (timeLabel || "").trim(); // "9:21 AM"

	// Try to parse "9:21 AM" using the stored "Jun 3"
	if (label.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i) && currentDateLabel) {
		let dateStrToParse = currentDateLabel;
		// Handle relative dates like "Today", "Yesterday"
		if (/^today$/i.test(dateStrToParse)) {
			dateStrToParse = now.toLocaleDateString("en-US", { month: "short", day: "numeric" }); // e.g., "Oct 27"
		} else if (/^yesterday$/i.test(dateStrToParse)) {
			const yesterday = new Date(now);
			yesterday.setDate(now.getDate() - 1);
			dateStrToParse = yesterday.toLocaleDateString("en-US", { month: "short", day: "numeric" }); // e.g., "Oct 26"
		}

		const fullDateStr = `${dateStrToParse} ${now.getFullYear()} ${label}`;
		const d = Date.parse(fullDateStr);
		if (!Number.isNaN(d)) {
			const parsedDate = new Date(d);
			// If date is in the future, assume it was last year
			if (parsedDate.getTime() > now.getTime() && !/today|yesterday/i.test(currentDateLabel)) {
				parsedDate.setFullYear(parsedDate.getFullYear() - 1);
			}
			return parsedDate.toISOString();
		}
	}

	// If no time label, try to parse the date label itself ("Jun 3", "Today", "Yesterday")
	if (currentDateLabel) {
		if (/^today$/i.test(currentDateLabel)) {
			now.setHours(12, 0, 0, 0);
			return now.toISOString();
		}
		if (/^yesterday$/i.test(currentDateLabel)) {
			const d = new Date(now);
			d.setDate(d.getDate() - 1);
			d.setHours(12, 0, 0, 0);
			return d.toISOString();
		}
		const md = Date.parse(`${currentDateLabel} ${now.getFullYear()}`);
		if (!Number.isNaN(md)) {
			const d = new Date(md);
			if (d.getTime() > now.getTime()) d.setFullYear(d.getFullYear() - 1);
			d.setHours(12, 0, 0, 0);
			return d.toISOString();
		}
	}

	return ""; // Return empty if all else fails
}

// ==============================================================================
// === SMARTER WAIT FOR THREAD OPEN =============================================
// ==============================================================================
// Waits until both header & list are present, AND the header matches the expected name.
async function waitForThreadOpen({ expectedName, timeoutMs = 15000 } = {}) {
	const start = Date.now();
	// Match against the start of the expected name, case-insensitive
	const shortExpectedName = (expectedName || "").trim().toLowerCase().slice(0, 20);
	console.log(`[LIX] Waiting for thread open, expecting header containing "${shortExpectedName}"...`);

	return new Promise((resolve) => {
		let checkInterval;
		let headerMatchFailures = 0;

		const cleanUp = (result) => {
			clearInterval(checkInterval);
			resolve(result);
		};

		checkInterval = setInterval(() => {
			const header = getActiveThreadHeaderName();
			const list = findActiveConversationList();
			const listHasMessages =
				list && (list.querySelector("li.msg-s-message-list__event") || list.querySelector("time"));

			// Make comparison more robust: ignore extra spaces and case
			const currentHeaderName = (header || "").trim().toLowerCase();
			const headerMatches = header && currentHeaderName.includes(shortExpectedName);

			if (headerMatches && list && listHasMessages) {
				console.log(`[LIX] ✓ Thread open verified for: ${header}`);
				cleanUp(true); // Success!
			} else if (list && listHasMessages && !headerMatches) {
				// If we have messages but wrong header, increment failure counter
				headerMatchFailures++;
				console.log(
					`[LIX] ... Found header "${
						header || "NULL"
					}", waiting for "${shortExpectedName}" (attempt ${headerMatchFailures})`
				);

				// If header keeps failing but we have messages, give up after 5 tries (2.5 seconds)
				if (headerMatchFailures >= 5) {
					console.warn(
						`[LIX] ⚠ Header verification failed 5 times, but messages are loaded. Proceeding anyway...`
					);
					cleanUp(true); // Proceed anyway
				}
			} else if (Date.now() - start > timeoutMs) {
				console.warn(
					`[LIX] ❌ Thread open TIMED OUT waiting for header matching "${shortExpectedName}". Last found header: "${
						header || "NULL"
					}"`
				);
				cleanUp(false); // Timeout
			}
		}, 500); // Check every 500ms

		// Failsafe timeout in case interval logic fails
		setTimeout(() => {
			cleanUp(false);
			console.warn(`[LIX] Thread open TIMED OUT (failsafe) waiting for header matching "${shortExpectedName}".`);
		}, timeoutMs + 200);
	});
}

function simulateRealClick(el) {
	const events = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"];
	for (const type of events) {
		const ok = el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
		if (!ok) break;
	}
}

async function openThreadCard(cardNode, meta) {
	// Get the name from the card FIRST, as meta might be stale if DOM changes
	const cardName = getName(cardNode) || meta.name;
	console.log(`[LIX] Simulating click on thread card: ${cardName}`);
	const link = cardNode.querySelector(LINK_SELECTOR) || cardNode.querySelector("a") || cardNode;
	simulateRealClick(link);

	// === INCREASED PAUSE TO PREVENT RACE CONDITION AND ALLOW LOADING ===
	console.log("[LIX] Pausing 2.5s to allow thread to fully load...");
	await sleep(2500); // Increased from 1500ms to 2500ms
	// =======================================

	const ok = await waitForThreadOpen({ expectedName: cardName, timeoutMs: 15000 });
	if (ok) return true;

	return ok; // Will be 'false' if timeout occurred
}

async function expandAllMoreButtons(listEl, rounds = 3) {
	for (let r = 0; r < rounds; r++) {
		let clicked = 0;
		listEl.querySelectorAll("button, a").forEach((el) => {
			const t = (el.textContent || "").trim().toLowerCase();
			if (!t) return;
			if (
				t === "see more" ||
				t === "show more" ||
				t.startsWith("see more") ||
				t.startsWith("show more") ||
				t === "more" ||
				t.includes("load previous") ||
				t.includes("load earlier") ||
				t.includes("previous messages") ||
				t.includes("earlier messages")
			) {
				el.click();
				clicked++;
			}
		});
		if (!clicked) break;
		if (clicked > 0) console.log(`[LIX] Clicked ${clicked} 'see more' buttons.`);
		await sleep(600);
	}
}

async function scrollListUpToLoadHistory(listEl, { maxUpScrolls = 30, pauseMs = 500 } = {}) {
	console.log("[LIX] Scrolling up to load history...");
	let lastFirstKey = "",
		stagnant = 0;
	for (let i = 0; i < maxUpScrolls; i++) {
		const itemsBefore = getMessageNodes(listEl);
		const firstBefore = itemsBefore[0];
		const firstKeyBefore = firstBefore ? firstBefore.outerHTML.slice(0, 120) : "";

		listEl.scrollTop = 0;
		await sleep(pauseMs);
		await expandAllMoreButtons(listEl, 1);

		const itemsAfter = getMessageNodes(listEl);
		const firstAfter = itemsAfter[0];
		const firstKeyAfter = firstAfter ? firstAfter.outerHTML.slice(0, 120) : "";

		if (firstKeyAfter === lastFirstKey) {
			stagnant++;
			if (stagnant >= 3) break;
		} else {
			stagnant = 0;
		}
		lastFirstKey = firstKeyAfter;
	}
	console.log("[LIX] Finished scrolling history.");
}

async function scrapeActiveThread({ perThreadLimit = 100, maxUpScrolls = 30 } = {}) {
	console.log("[LIX] --- Scraping Active Thread ---");

	const listEl = findActiveConversationList();
	if (!listEl) {
		console.error(
			"[LIX] CRITICAL FAILURE: findActiveConversationList() failed. Could not find message container. Check its selector. Skipping thread."
		);
		return ""; // Return an empty string
	}
	console.log("[LIX] Found active message list container:", listEl);

	// Give the thread more time to fully load before scrolling
	await sleep(1000);

	await scrollListUpToLoadHistory(listEl, { maxUpScrolls, pauseMs: 500 });
	await expandAllMoreButtons(listEl, 2);

	// Wait a bit more after expanding buttons
	await sleep(500);

	const nodes = getMessageNodes(listEl);
	console.log(`[LIX] Found ${nodes.length} total message nodes.`);

	// DEBUG: Log the first few nodes to verify structure
	if (nodes.length > 0) {
		console.log("[LIX] Sample message node HTML:", nodes[0]?.outerHTML?.slice(0, 500));
	}

	let conversationString = "";
	currentDateLabel = ""; // Reset date label for each new thread

	// We must loop over each node, which is an <li>
	for (const node of nodes.slice(-perThreadLimit)) {
		// Each <li> can contain *multiple* message bubbles (div.msg-s-event-listitem)
		// OR it can be a date heading

		// First, check if this node IS a date heading
		const dateHeading = textFrom(node, ["time.msg-s-message-list__time-heading"]);
		if (dateHeading) {
			currentDateLabel = dateHeading.toUpperCase(); // Store "SATURDAY", "TODAY" etc.
			conversationString += `\n\n--- ${currentDateLabel} ---\n`;
		}

		const messageBubbles = node.querySelectorAll("div.msg-s-event-listitem");

		// DEBUG: Log how many bubbles found
		if (messageBubbles.length > 0) {
			console.log(`[LIX] Found ${messageBubbles.length} message bubbles in this node`);
		}

		for (const bubble of messageBubbles) {
			const sender = getMessageSender(bubble) || "";
			let timeLabel = getMessageTimeLabel(bubble) || "";
			// Pass the bubble node to get ISO, it needs context if timeLabel is missing
			const dateISO = getMessageISO(bubble, timeLabel) || ""; // Get ISO for potential use, though not directly in string

			if (timeLabel) timeLabel = `(${timeLabel})`; // Add parenthesis

			const text = getMessageText(bubble) || "";

			// DEBUG: Log what we extracted
			console.log(
				`[LIX] Message extracted - Sender: "${sender}", Time: "${timeLabel}", Text length: ${text.length}`
			);

			if (text) {
				// Only add if there's text
				conversationString += `\n${sender} ${timeLabel}\n${text}\n`;
			}
		}
	}

	console.log(`[LIX] Total conversation string length: ${conversationString.length} chars`);

	if (nodes.length > 0 && conversationString.length === 0) {
		console.warn(
			"[LIX] WARNING: Found message nodes, but extracted 0 messages. This means getMessageSender(), getMessageText(), etc. selectors are broken. Dumping raw nodes for debugging:"
		);
		console.log(nodes.slice(0, 3)); // Log first 3 nodes
	} else {
		console.log(`[LIX] Successfully extracted conversation string (${conversationString.length} chars).`);
	}

	return conversationString.trim(); // Return the single formatted string
}

async function extractConversationLogs({ maxThreads = 50, perThreadLimit = 100, maxUpScrolls = 30 } = {}) {
	console.log("[LIX] ===== STARTING CONVERSATION LOG EXPORT =====");
	const cards = getConversationCardNodes();
	// Include BOTH read and unread messages, just limit by maxThreads
	const allCards = cards.slice(0, maxThreads);
	console.log(`[LIX] Found ${cards.length} total cards, processing ${allCards.length} (including unread).`);

	const results = [];
	const processedThreadUrls = new Set(); // Track which threads we've already processed
	const processedNames = new Set(); // Also track by name as backup

	for (let i = 0; i < allCards.length; i++) {
		const card = allCards[i];
		const meta = parseCard(card); // 'meta.name' will be from the card
		const cardName = meta.name || "... (name not found on card)";

		// Create a unique identifier for this thread
		const threadIdentifier = meta.threadUrl || cardName;

		// Check if we've already processed this thread
		if (processedThreadUrls.has(threadIdentifier) || processedNames.has(cardName)) {
			console.warn(`[LIX] SKIPPING: Already processed thread "${cardName}" (${i + 1}/${allCards.length})`);
			continue;
		}

		console.log(`[LIX] --- Processing Thread ${i + 1}/${allCards.length}: ${cardName} (${meta.unread ? 'UNREAD' : 'read'}) ---`);

		// If thread is UNREAD, don't open it - just add metadata without conversation
		if (meta.unread) {
			console.log(`[LIX] Thread is UNREAD - skipping conversation extraction, adding metadata only`);
			
			// Mark as processed
			processedThreadUrls.add(meta.threadUrl || threadIdentifier);
			processedNames.add(cardName);
			
			// Add to results with empty conversation
			results.push({
				name: cardName,
				status: "Unread",
				unread: true,
				snippet: meta.snippet || "",
				dateISO: meta.dateISO || "",
				timeLabel: meta.timeLabel || "",
				threadUrl: meta.threadUrl || "",
				profileUrl: meta.profileUrl || "",
				conversationString: "", // Empty - not extracted
			});
			
			console.log(`[LIX] ✓ Added unread thread "${cardName}" without opening (${results.length} threads saved)`);
			continue; // Skip to next thread
		}

		// For READ threads, open and extract conversation
		const opened = await openThreadCard(card, meta);
		if (!opened) {
			console.warn(`[LIX] FAILED to open/verify thread from card: ${cardName}. Skipping.`);
			continue;
		}

		const activeHeaderName = getActiveThreadHeaderName();
		// Use card name as a fallback ONLY if header name is truly empty
		const threadName = activeHeaderName || cardName;
		console.log(`[LIX] Successfully opened thread: ${threadName}`);

		// refresh threadUrl from the address bar after opening
		const currentThreadUrl = location.href.startsWith("https://www.linkedin.com/messaging/thread/")
			? location.href
			: meta.threadUrl || "";

		// Extract profile URL from the active thread header - try multiple selectors
		let profileUrl = meta.profileUrl || "";
		const profileSelectors = [
			'aside.msg-overlay-conversation-bubble a[href*="/in/"]',
			'section a[href*="/in/"]',
			'header a[href*="/in/"]',
			'.msg-thread a[href*="/in/"]',
			'.msg-overlay-conversation-bubble__content a[href*="/in/"]',
			'a.msg-thread__link-to-profile[href*="/in/"]',
			'a[data-control-name="view_profile"][href*="/in/"]'
		];
		
		for (const sel of profileSelectors) {
			const profileLink = document.querySelector(sel);
			if (profileLink) {
				let href = profileLink.getAttribute('href') || '';
				if (href.startsWith('/')) href = `https://www.linkedin.com${href}`;
				// Clean the URL
				href = href.replace(/^https?:\/\/(www\.)?linkedin\.com/, 'https://www.linkedin.com')
					.replace(/([?#].*)$/, '');
				if (href.includes('/in/')) {
					profileUrl = href;
					console.log(`[LIX] Extracted profile URL from selector "${sel}": ${profileUrl}`);
					break;
				}
			}
		}
		
		if (!profileUrl) {
			console.warn(`[LIX] Could not extract profile URL for thread: ${threadName}`);
		}

		// Check again if we've processed this URL (in case it wasn't available before)
		if (currentThreadUrl && processedThreadUrls.has(currentThreadUrl)) {
			console.warn(`[LIX] SKIPPING: Already processed this thread URL: ${currentThreadUrl}`);
			continue;
		}

		// This now returns a single string
		const conversationString = await scrapeActiveThread({ perThreadLimit, maxUpScrolls });

		// Mark this thread as processed BEFORE adding to results
		processedThreadUrls.add(currentThreadUrl || threadIdentifier);
		processedNames.add(threadName);
		processedNames.add(cardName); // Also add the card name

		// Collect ALL information together for this thread
		results.push({
			name: threadName, // Use the CORRECT name from header
			status: meta.status || "", // Status from card
			unread: meta.unread || false, // Unread flag
			snippet: meta.snippet || "", // Last message snippet
			dateISO: meta.dateISO || "", // ISO date
			timeLabel: meta.timeLabel || "", // Time label
			threadUrl: currentThreadUrl, // Thread URL from address bar
			profileUrl: profileUrl, // Profile URL extracted when opened
			conversationString, // Full conversation text
		});

		console.log(
			`[LIX] ✓ Finished processing "${threadName}" (${results.length} threads saved). Pausing 800ms before next thread...`
		);
		await sleep(800); // Increased from 300ms to 800ms to give LinkedIn time to settle
	}

	console.log("[LIX] ===== CONVERSATION LOG EXPORT FINISHED =====");
	console.log(`[LIX] Total threads scraped: ${results.length}. Returning data to popup.`);
	console.log("[LIX] Final Data:", results);
	return results;
}

//////////////////////////
// Bridge to popup
//////////////////////////
chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
	if (!msg || !msg.__LIX__) return;
	console.log("[LIX] Received command from popup:", msg.fn);
	(async () => {
		try {
			switch (msg.fn) {
				case "autoScroll":
					await autoScroll(msg.args || {});
					sendResponse({ ok: true });
					break;
				case "extractConversations":
					sendResponse(extractConversations());
					break;
				case "extractConversationLogs":
					{
						const { maxThreads = 50, perThreadLimit = 100, maxUpScrolls = 30 } = msg.args || {};
						const data = await extractConversationLogs({ maxThreads, perThreadLimit, maxUpScrolls });
						sendResponse(data);
					}
					break;
				default:
					sendResponse({ error: "Unknown command" });
			}
		} catch (e) {
			console.error("[LIX] Error during command execution:", e);
			sendResponse({ error: e?.message || String(e) });
		}
	})();
	return true;
});
