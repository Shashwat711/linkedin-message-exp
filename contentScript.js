// contentScript.js
// Runs on https://www.linkedin.com/messaging/*
// Extracts: name, snippet (from list), time label, ISO date, unread, status, thread URL, profile URL.
// Never opens threads. Blocks clicks only during autoScroll.

//////////////////////////
// Safety: click blocking
//////////////////////////
let blockThreadClicks = false;
const LINK_SELECTOR = 'a[href*="/messaging/thread/"]';

function isThreadLink(el) { return el && el.closest && el.closest(LINK_SELECTOR); }

function interceptEvent(e) {
  if (!blockThreadClicks) return;
  if (isThreadLink(e.target)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    e.stopPropagation();
  }
}
["click","auxclick","mousedown","mouseup","pointerdown","pointerup"].forEach(ev =>
  document.addEventListener(ev, interceptEvent, true)
);
document.addEventListener("keydown", (e) => {
  if (!blockThreadClicks) return;
  if (e.key === "Enter" && isThreadLink(document.activeElement)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    e.stopPropagation();
  }
}, true);

//////////////////////////
// Helpers
//////////////////////////
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

function findListContainer() {
  const candidates = [
    'div.msg-conversations-container__conversations-list',
    'div.scaffold-layout__list-detail-inner',
    'div.msg-app__conversations',
    'div[role="list"]',
    'div.msg-conversations-container'
  ];
  for (const sel of candidates) {
    const el = document.querySelector(sel);
    if (el && el.scrollHeight > el.clientHeight) return el;
  }
  return document.scrollingElement || document.body;
}

async function autoScroll({ maxScrolls = 60, pauseMs = 700 } = {}) {
  const box = findListContainer();
  let lastHeight = -1;
  let sameCount = 0;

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
}

function textFrom(node, selectors) {
  for (const sel of selectors) {
    const el = node.querySelector(sel);
    const txt = el && el.textContent && el.textContent.trim();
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

// --- Name ---
function getName(node) {
  const name = textFrom(node, [
    ".msg-conversation-listitem__participant-names",
    ".msg-conversation-card__participant-names",
    'span[title].msg-conversation-card__participants',
    "h3"
  ]);
  if (name) return name;

  // fallback: first part of aria-label
  const link = node.querySelector(LINK_SELECTOR);
  const aria = link?.getAttribute?.("aria-label") || "";
  const first = aria.split(",")[0]?.trim();
  return first || "";
}

// --- Snippet ---
// Prioritize the class you showed: .msg-conversation-card__message-snippet
function getSnippet(node) {
  let snip = textFrom(node, [
    "p.msg-conversation-card__message-snippet"
  ]);
  if (snip) return snip.replace(/\s+/g, " ").trim();

  // secondary (older/other UIs)
  snip = textFrom(node, [
    ".msg-conversation-card__message-snippet-body",
    ".msg-conversation-listitem__message-snippet-body",
    ".msg-s-message-list__event > p",
    "[data-test-conversation-message-snippet]"
  ]);
  if (snip) return snip.replace(/\s+/g, " ").trim();

  // last resort: aria-label second token often is the snippet
  const link = node.querySelector(LINK_SELECTOR);
  const aria = link?.getAttribute?.("aria-label") || "";
  const parts = aria.split(",").map(s => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const candidate = parts.find((p, i) => i > 0 && p.includes(":")) || parts[1];
    if (candidate) return candidate.replace(/\s+/g, " ").trim();
  }
  return "";
}

// --- Unread ---
function isUnread(node) {
  // Badge number (blue pill)
  const badge = node.querySelector(
    '[class*="badge"]:not([aria-hidden="true"]), [data-test-badge], [data-test-artdeco-badge]'
  );
  const badgeText = badge?.textContent?.trim();
  if (badgeText && /\d+/.test(badgeText)) return true;

  const unreadClassHints = [
    "msg-conversation-listitem--unread",
    "msg-conversation-card--unread",
    "unread",
    "t-bold"
  ];
  if (unreadClassHints.some(c => (node.className || "").toLowerCase().includes(c))) return true;

  const link = node.querySelector(LINK_SELECTOR);
  const aria = link?.getAttribute?.("aria-label") || "";
  if (/\bunread\b/i.test(aria)) return true;

  if (node.querySelector('[aria-label*="unread" i]')) return true;

  return false;
}

// --- Time ---
function getTimeLabel(node) {
  return textFrom(node, [
    ".msg-conversation-card__time",
    ".msg-conversation-listitem__time-stamp",
    "time"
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

  const timeOnly = label.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (timeOnly) {
    let [, hh, mm, ampm] = timeOnly;
    let H = parseInt(hh, 10);
    const M = parseInt(mm, 10);
    if (/PM/i.test(ampm) && H !== 12) H += 12;
    if (/AM/i.test(ampm) && H === 12) H = 0;
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), H, M, 0, 0);
    return d.toISOString();
  }

  if (/^yesterday$/i.test(label)) {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    d.setHours(12, 0, 0, 0);
    return d.toISOString();
  }

  const md = Date.parse(`${label} ${now.getFullYear()}`);
  if (!Number.isNaN(md)) {
    const d = new Date(md);
    if (d.getTime() > now.getTime()) d.setFullYear(d.getFullYear() - 1);
    d.setHours(12, 0, 0, 0);
    return d.toISOString();
  }

  const any = Date.parse(label);
  if (!Number.isNaN(any)) return new Date(any).toISOString();

  return "";
}

// --- Card parsing ---
function parseCard(node) {
  const name = getName(node);
  const snippet = getSnippet(node); // "You: …" or "Name: …"
  const timeLabel = getTimeLabel(node);
  const dateISO = getTimeISO(node, timeLabel);

  // Thread URL
  let url = attrFrom(node, [
    "a.msg-conversation-listitem__link",
    'a[data-control-name="conversation_card"]',
    'a[href*="/messaging/thread/"]'
  ], "href");
  if (url && url.startsWith("/")) url = `https://www.linkedin.com${url}`;

  // Profile URL (from avatar link or any /in/ link)
  let profileUrl = attrFrom(node, [
    'a.msg-conversation-card__profile-link',
    'a[href*="/in/"]'
  ], "href");
  if (profileUrl && profileUrl.startsWith("/")) profileUrl = `https://www.linkedin.com${profileUrl}`;

  const unread = isUnread(node);

  const lowered = (snippet || "").toLowerCase();
  const youPrefix =
    lowered.startsWith("you:") ||
    lowered.startsWith("you •") ||
    lowered.startsWith("you –") ||
    lowered.startsWith("you -");

  // Your rules: Unread > You sent last > They sent last
  let status;
  if (unread)        status = "Unread";
  else if (youPrefix) status = "Need to follow up";
  else               status = "Need to reply";

  return { name, snippet, timeLabel, dateISO, url, profileUrl, unread, status };
}

function getConversationCardNodes() {
  const selectors = [
    'li.msg-conversation-listitem',
    'div.msg-conversation-card',
    'div[data-control-name="conversation_card"]',
    'a.msg-conversation-listitem__link'
  ];
  const found = new Set();
  selectors.forEach(sel => {
    document.querySelectorAll(sel).forEach(n => found.add(n.closest('li') || n));
  });
  return Array.from(found).filter(Boolean);
}

function extractConversations() {
  const nodes = getConversationCardNodes();
  const rows = nodes.map(parseCard).filter(r => r.name || r.snippet || r.url);

  // Dedup
  const seen = new Set();
  const unique = [];
  for (const r of rows) {
    const key = r.url || `${r.name}|${r.timeLabel}|${(r.snippet || "").slice(0,24)}`;
    if (!seen.has(key)) { seen.add(key); unique.push(r); }
  }
  return unique;
}

//////////////////////////
// Bridge to popup
//////////////////////////
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.__LIX__) return;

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
        default:
          sendResponse({ error: "Unknown command" });
      }
    } catch (e) {
      sendResponse({ error: e?.message || String(e) });
    }
  })();

  return true;
});
