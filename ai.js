// ai.js — Claude API wrapper for triage and reply drafting.
// Exposes window.LIX_AI = { triageAll, draftReply, CATEGORIES, PRIORITIES }.

const ANTHROPIC_ENDPOINT = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

const CATEGORIES = [
  "Lead",
  "Recruiter",
  "Pitch",
  "Networking",
  "Personal",
  "Newsletter",
  "Spam",
  "Other",
];
const PRIORITIES = ["High", "Medium", "Low"];

const TRIAGE_SYSTEM = `You are triaging LinkedIn inbox threads for a busy professional.

For each thread you receive, produce a single JSON object with these fields:
- category: one of ${CATEGORIES.map((c) => `"${c}"`).join(", ")}.
    Lead = a potential customer, prospect, or business opportunity for the user.
    Recruiter = recruiter, hiring manager, or job outreach.
    Pitch = someone pitching THEIR product/service/agency to the user.
    Networking = intro, warm connection, mutual interest, generic "let's connect".
    Personal = friend, colleague, or clearly known contact continuing a conversation.
    Newsletter = automated broadcast, notification, or newsletter-style message.
    Spam = obvious spam, mass outreach, low-effort copy-paste.
    Other = anything that does not clearly fit above.
- priority: "High" (respond in the next day), "Medium" (respond this week), "Low" (can wait or archive).
- summary: one short sentence, max 15 words, describing what the person wants.
- suggested_action: one short sentence, max 15 words, describing how the user should respond.

Be concise and pragmatic. Make your best inference when information is limited.`;

async function callClaude(apiKey, body) {
  const res = await fetch(ANTHROPIC_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Claude API ${res.status}: ${errText.slice(0, 240)}`);
  }
  return res.json();
}

function textFromResponse(data) {
  const block = data && data.content && data.content.find
    ? data.content.find((b) => b.type === "text")
    : null;
  return block ? block.text : "";
}

async function triageOne(apiKey, model, thread) {
  const userText =
    `Contact name: ${thread.name || "(unknown)"}\n` +
    `Thread status: ${thread.status || "(unknown)"}\n` +
    `Time label: ${thread.timeLabel || ""}\n` +
    `Latest message snippet:\n${thread.snippet || "(no snippet)"}`;

  const body = {
    model,
    max_tokens: 400,
    system: TRIAGE_SYSTEM,
    messages: [{ role: "user", content: userText }],
    output_config: {
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: {
            category: { type: "string", enum: CATEGORIES },
            priority: { type: "string", enum: PRIORITIES },
            summary: { type: "string" },
            suggested_action: { type: "string" },
          },
          required: ["category", "priority", "summary", "suggested_action"],
          additionalProperties: false,
        },
      },
    },
  };

  const data = await callClaude(apiKey, body);
  const text = textFromResponse(data);
  return JSON.parse(text);
}

// Run async tasks with a concurrency cap.
async function mapWithConcurrency(items, limit, worker, onProgress) {
  const results = new Array(items.length);
  let nextIdx = 0;
  let done = 0;
  const runnerCount = Math.max(1, Math.min(limit, items.length));
  const runners = [];
  for (let r = 0; r < runnerCount; r++) {
    runners.push((async () => {
      while (true) {
        const i = nextIdx++;
        if (i >= items.length) return;
        try {
          const value = await worker(items[i], i);
          results[i] = { ok: true, value };
        } catch (e) {
          results[i] = { ok: false, error: e.message || String(e) };
        }
        done++;
        if (onProgress) onProgress(done, items.length);
      }
    })());
  }
  await Promise.all(runners);
  return results;
}

async function triageAll({ apiKey, model, threads, concurrency = 5, onProgress }) {
  if (!apiKey) throw new Error("Missing Anthropic API key. Open AI Settings.");
  if (!threads || !threads.length) throw new Error("No threads to triage.");
  return mapWithConcurrency(
    threads,
    concurrency,
    (t) => triageOne(apiKey, model, t),
    onProgress,
  );
}

async function draftReply({ apiKey, model, thread, persona }) {
  if (!apiKey) throw new Error("Missing Anthropic API key. Open AI Settings.");
  const personaLine = persona
    ? `Speaker context (about the user replying): ${persona}\n`
    : "";
  const system =
    `You are helping a professional draft a LinkedIn reply.\n${personaLine}` +
    `Given the conversation below, write a concise, natural, first-person reply from the user. ` +
    `Match the tone already established in the thread. Keep it under 120 words unless the situation clearly calls for more. ` +
    `Do not add a greeting if the conversation is already ongoing. Do not add a signature. ` +
    `Return only the reply text, no preamble or meta commentary.`;

  const body = {
    model,
    max_tokens: 800,
    system,
    messages: [{
      role: "user",
      content:
        `Contact: ${thread.name || "(unknown)"}\n\n` +
        `Conversation:\n${thread.conversationString || "(no conversation available)"}\n\n` +
        `Draft the next reply from me.`,
    }],
  };
  const data = await callClaude(apiKey, body);
  return textFromResponse(data).trim();
}

window.LIX_AI = { triageAll, draftReply, CATEGORIES, PRIORITIES };
