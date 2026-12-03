// The only module that imports omp. `ExtensionAPI` is imported as a type only,
// so it is erased at runtime and needs no resolution inside the bundle.

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { loadConfig } from "./config";
import { translateCot } from "./translate";
import { createThinkingRenderer, key, type TranslateState } from "./render";
import { isAlreadyTargetLanguage } from "./lang";

// Extract finalized thinking strings from a loosely-typed message content array
// using runtime narrowing, so a changed host payload is never silently mis-read.
function thinkingStringsFromContent(content: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(content)) return out;
  for (const raw of content) {
    if (!raw || typeof raw !== "object") continue;
    const type = "type" in raw && typeof raw.type === "string" ? raw.type : "";
    const thinking = "thinking" in raw && typeof raw.thinking === "string" ? raw.thinking : "";
    if (type === "thinking" && thinking.trim()) out.push(thinking);
  }
  return out;
}

export default function cotTranslate(pi: ExtensionAPI) {
  const config = loadConfig();
  const state: TranslateState = {
    config,
    entries: new Map(),
    rerenders: new Set(),
    seenTexts: new Set(),
  };
  const sessionAbort = new AbortController();
  // COT already written in the target language: recorded so it is never
  // translated nor drawn, and so dedup does not re-check it on every event.
  const skipped = new Set<string>();
  let buffer = ""; // current thinking-block accumulator
  let warned = false;
  const shortError = (err: unknown): string =>
    err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160);

  pi.setLabel("COT Translate");
  pi.registerAssistantThinkingRenderer(createThinkingRenderer(state));

  pi.on("session_start", (_e, ctx) => {
    if (!config.configured && !warned) {
      warned = true;
      ctx.ui.notify(
        "COT Translate: set OMP_COT_TRANSLATE_BASE_URL and OMP_COT_TRANSLATE_MODEL (see README)",
        "warning",
      );
    }
    // Backfill: translate COT already in this session's branch (resume / reload).
    for (const entry of ctx.sessionManager.getBranch()) {
      if (!entry || typeof entry !== "object") continue;
      if (!("type" in entry) || entry.type !== "message") continue;
      if (!("message" in entry)) continue;
      const msg = entry.message;
      if (!msg || typeof msg !== "object") continue;
      if (!("role" in msg) || msg.role !== "assistant") continue;
      if (!("content" in msg)) continue;
      for (const t of thinkingStringsFromContent(msg.content)) enqueue(t);
    }
  });

  pi.on("message_update", (event) => {
    if (!config.configured || !config.enabled) return;
    if (!event || typeof event !== "object" || !("assistantMessageEvent" in event)) return;
    const ae = event.assistantMessageEvent;
    if (!ae || typeof ae !== "object") return;
    const type = "type" in ae && typeof ae.type === "string" ? ae.type : "";
    const delta = "delta" in ae && typeof ae.delta === "string" ? ae.delta : "";
    const content = "content" in ae && typeof ae.content === "string" ? ae.content : "";
    switch (type) {
      case "thinking_start":
        buffer = "";
        break;
      case "thinking_delta":
        buffer += delta;
        break;
      case "thinking_end": {
        // Prefer accumulated deltas; fall back to the end-event's full content.
        const text = buffer || content;
        buffer = "";
        if (text.trim()) enqueue(text);
        break;
      }
      case "done":
      case "error":
        buffer = "";
        break;
    }
  });

  pi.on("message_end", (event) => {
    // Coverage sweep: translate any thinking block the delta path missed
    // (dedup makes it free). message_end carries a detached finalized snapshot.
    if (!event || typeof event !== "object" || !("message" in event)) return;
    const msg = event.message;
    if (!msg || typeof msg !== "object" || !("content" in msg)) return;
    for (const t of thinkingStringsFromContent(msg.content)) enqueue(t);
  });

  pi.on("session_shutdown", () => {
    sessionAbort.abort();
    state.rerenders.clear();
    state.entries.clear();
    state.seenTexts.clear();
    skipped.clear();
  });

  pi.registerCommand("cot-translate", {
    description: "COT translation: status | on | off | lang <text> | test <text>",
    handler: async (args, ctx) => {
      const sub = args.trim().split(/\s+/)[0] ?? "";
      const restText = args.trim().slice(sub.length).trim();
      if (sub === "on" || sub === "off") {
        config.enabled = sub === "on";
        if (!config.enabled) {
          state.entries.clear();
        } else {
          for (const k of state.seenTexts) enqueue(k);
        }
        for (const r of state.rerenders) { try { r(); } catch {} }
        return ctx.ui.notify(`COT translation ${config.enabled ? "on" : "off"}`, "info");
      }
      if (sub === "lang" && restText) {
        config.targetLang = restText; // any free-form language string
        state.entries.clear(); // invalidate: translations are language-specific
        skipped.clear(); // language changed: previous skip decisions no longer hold
        for (const k of state.seenTexts) enqueue(k); // re-translate visible COT
        for (const r of state.rerenders) { try { r(); } catch {} }
        return ctx.ui.notify(`COT target language → ${config.targetLang}`, "info");
      }
      if (sub === "test" && restText) {
        try {
          const out = await translateCot(restText, config, AbortSignal.timeout(config.timeoutMs));
          return ctx.ui.notify(`COT test ⇒ ${out}`, "info");
        } catch (err) {
          return ctx.ui.notify(`COT test failed: ${shortError(err)}`, "warning");
        }
      }
      // default: status
      return ctx.ui.notify(
        `COT ${config.enabled ? "on" : "off"} | lang=${config.targetLang} | endpoint=${config.endpoint} | model=${config.model} | cached=${state.entries.size}`,
        "info",
      );
    },
  });

  function enqueue(text: string) {
    const k = key(text);
    if (!k) return;
    state.seenTexts.add(k);
    if (state.entries.has(k) || skipped.has(k)) return; // dedup incl. already-target skips
    if (!config.configured || !config.enabled) return;
    if (isAlreadyTargetLanguage(k, config.targetLang)) {
      skipped.add(k); // already the target language: no LLM call, no translation row
      return;
    }
    if (state.entries.size > 500) {
      state.entries.delete(state.entries.keys().next().value!); // bounded
    }
    state.entries.set(k, { status: "pending" });
    void runTranslation(k); // isolated; never rejects
  }

  async function runTranslation(k: string) {
    try {
      const signal = AbortSignal.any([sessionAbort.signal, AbortSignal.timeout(config.timeoutMs)]);
      const out = await translateCot(k, config, signal);
      state.entries.set(k, { status: "done", text: out });
    } catch (err) {
      state.entries.set(k, { status: "error", error: shortError(err) });
      pi.logger?.warn?.(`[cot-translate] ${shortError(err)}`);
    }
    for (const r of state.rerenders) { try { r(); } catch {} }
  }
}
