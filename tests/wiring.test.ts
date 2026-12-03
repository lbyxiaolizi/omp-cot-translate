import { test, expect, afterAll } from "bun:test";
import cotTranslate from "../src/index";

interface CapturedBody {
  model?: string;
  messages?: { role?: string; content?: string }[];
  stream?: boolean;
}
interface Captured {
  url: string;
  body: CapturedBody;
  headers: Record<string, string>;
}

const captured: Captured[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const body = JSON.parse(await request.text()) as CapturedBody;
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    captured.push({ url: request.url, body, headers });
    return Response.json({
      choices: [
        { message: { content: "【译文】" + String(body.messages?.[1]?.content ?? "").slice(0, 60) } },
      ],
    });
  },
});
const base = `http://127.0.0.1:${server.port}`;

// The factory calls loadConfig() with no args, i.e. process.env. Pin every key
// deterministically here and restore afterwards.
const ENV: Record<string, string> = {
  OMP_COT_TRANSLATE_BASE_URL: base + "/v1",
  OMP_COT_TRANSLATE_MODEL: "echo",
  OMP_COT_TRANSLATE_API_KEY: "k",
  OMP_COT_TRANSLATE_TARGET_LANG: "简体中文 (zh-CN)",
  OMP_COT_TRANSLATE_ENABLED: "1",
  OMP_COT_TRANSLATE_TIMEOUT_MS: "3000",
  OMP_COT_TRANSLATE_SYSTEM_PROMPT: "",
};
const saved: Record<string, string | undefined> = {};
for (const k of Object.keys(ENV)) {
  saved[k] = process.env[k];
  process.env[k] = ENV[k];
}

afterAll(() => {
  server.stop(true);
  for (const k of Object.keys(ENV)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

type EventHandler = (event?: unknown, ctx?: unknown) => unknown;
type Renderer = (context: unknown) => unknown;
type Command = { description: string; handler: (args: string, ctx: unknown) => unknown };

function makeHarness() {
  const notifications: { msg: string; level?: string }[] = [];
  const labels: string[] = [];
  const warnings: string[] = [];
  let branch: unknown[] = [];
  const handlers: Record<string, EventHandler[]> = {};
  let renderer: Renderer | undefined;
  let command: Command | undefined;

  const pi = {
    setLabel: (l: string) => { labels.push(l); },
    registerAssistantThinkingRenderer: (fn: Renderer) => { renderer = fn; },
    on: (name: string, fn: EventHandler) => { (handlers[name] ||= []).push(fn); },
    registerCommand: (_name: string, def: Command) => { command = def; },
    logger: { warn: (m: string) => { warnings.push(m); } },
  };
  const ctx = {
    ui: { notify: (msg: string, level?: string) => { notifications.push({ msg, level }); } },
    sessionManager: { getBranch: () => branch },
  };
  cotTranslate(pi as unknown as Parameters<typeof cotTranslate>[0]);

  // Deterministic settle signal: the extension calls every stored requestRender
  // callback when a translation finishes (and once synchronously from some
  // commands). Await that real signal instead of polling with wall-clock timers.
  const waiters: { pred: () => boolean; resolve: () => void }[] = [];
  const requestRender = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred()) {
        const w = waiters.splice(i, 1)[0];
        w.resolve();
      }
    }
  };
  renderer!({ text: "", requestRender }); // register once (no entry for "")
  const waitUntil = (pred: () => boolean): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    if (pred()) resolve();
    else waiters.push({ pred, resolve });
    return promise;
  };

  const fire = (name: string, event: unknown) => {
    for (const h of handlers[name] ?? []) h(event, ctx);
  };
  const run = (args: string) => command!.handler(args, ctx);
  const rend = (): Renderer => renderer!;

  return {
    notifications, labels, warnings,
    fire, run, rend, waitUntil,
    setBranch: (b: unknown[]) => { branch = b; },
  };
}

function rowsOf(renderer: Renderer, text: string): string[] {
  const out: unknown = renderer({ text }); // no requestRender -> no new registration
  if (out && typeof out === "object" && "render" in out) {
    const render: unknown = out.render;
    if (typeof render === "function") {
      const result: unknown = render(80);
      return Array.isArray(result) ? result.map(String) : [];
    }
  }
  return [];
}

// message_update (thinking deltas) + message_end (finalized sweep) for the same
// COT must produce exactly one LLM call (dedup) and the renderer must show the
// translation rows below the original text.
test("streamed and swept COT translate once (dedup) and render", async () => {
  captured.length = 0;
  const h = makeHarness();
  expect(h.labels).toContain("COT Translate");

  const done = h.waitUntil(() => rowsOf(h.rend(), "Let me think").join("\n").includes("【译文】"));
  h.fire("session_start", {});
  h.fire("message_update", { assistantMessageEvent: { type: "thinking_start" } });
  h.fire("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "Let me " } });
  h.fire("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "think" } });
  h.fire("message_update", { assistantMessageEvent: { type: "thinking_end", content: "Let me think" } });
  h.fire("message_end", { message: { content: [{ type: "thinking", thinking: "Let me think" }] } });
  await done;

  expect(captured.length).toBe(1);
  const cap = captured[0];
  expect(cap.url.endsWith("/v1/chat/completions")).toBe(true);
  expect(cap.body.stream).toBe(false);
  expect(cap.body.model).toBe("echo");
  expect(cap.body.messages?.[0]?.content).toContain("简体中文 (zh-CN)");
  expect(cap.body.messages?.[1]?.content).toBe("Let me think");
  expect(cap.headers["authorization"]).toBe("Bearer k");

  const rows = rowsOf(h.rend(), "Let me think").join("\n");
  expect(rows).toContain("[COT 译文 → 简体中文 (zh-CN)]");
  expect(rows).toContain("【译文】Let me think");
  expect(rowsOf(h.rend(), "not enqueued")).toEqual([]);
});

// session_start backfill (resume) + the full /cot-translate command lifecycle.
test("session_start backfill and command lifecycle", async () => {
  captured.length = 0;
  const h = makeHarness();
  h.setBranch([
    { type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "resumed thought" }] } },
    { type: "message", message: { role: "user", content: [] } },
  ]);

  const backfilled = h.waitUntil(() => rowsOf(h.rend(), "resumed thought").join("\n").includes("【译文】"));
  h.fire("session_start", {});
  await backfilled;
  expect(rowsOf(h.rend(), "resumed thought").join("\n")).toContain("【译文】resumed thought");

  // /cot-translate test <text>
  h.notifications.length = 0;
  await h.run("test Let me think");
  expect(h.notifications.at(-1)?.msg).toContain("【译文】Let me think");

  // /cot-translate (status)
  h.notifications.length = 0;
  await h.run("");
  expect(h.notifications.at(-1)?.msg).toContain("endpoint=");

  // /cot-translate lang <free text> invalidates and re-translates with the new
  // language embedded in the system message; the label updates too.
  captured.length = 0;
  const relang = h.waitUntil(
    () => captured.some(c => c.body.messages?.[0]?.content?.includes("日本語")),
  );
  h.notifications.length = 0;
  await h.run("lang 日本語");
  await relang;
  expect(h.notifications.at(-1)?.msg).toContain("日本語");
  expect(captured.some(c => c.body.messages?.[0]?.content?.includes("日本語"))).toBe(true);
  expect(rowsOf(h.rend(), "resumed thought").join("\n")).toContain("[COT 译文 → 日本語]");

  // /cot-translate off -> no translation rows
  h.notifications.length = 0;
  await h.run("off");
  expect(h.notifications.at(-1)?.msg).toContain("off");
  expect(rowsOf(h.rend(), "resumed thought")).toEqual([]);

  // /cot-translate on -> re-translates visible COT
  const reon = h.waitUntil(() => rowsOf(h.rend(), "resumed thought").join("\n").includes("【译文】"));
  h.notifications.length = 0;
  await h.run("on");
  await reon;
  expect(h.notifications.at(-1)?.msg).toContain("on");
  expect(rowsOf(h.rend(), "resumed thought").join("\n")).toContain("【译文】resumed thought");

  // session_shutdown is a clean, non-throwing teardown
  let threw = false;
  try { h.fire("session_shutdown", {}); } catch { threw = true; }
  expect(threw).toBe(false);
});

// A COT already in the target language must not trigger any translation call
// (no LLM request, no translation row). Changing the language invalidates that
// decision, so the same COT is translated afterwards.
test("COT already in the target language is not translated until the language changes", async () => {
  captured.length = 0;
  const h = makeHarness();
  const zh = "这是一段中文思维链内容，用来确认已经符合目标语言时不会触发翻译调用。";

  h.fire("message_end", { message: { content: [{ type: "thinking", thinking: zh }] } });
  expect(rowsOf(h.rend(), zh)).toEqual([]); // no translation row
  expect(captured.length).toBe(0);          // no LLM call made at all

  // Switch to English: this Chinese COT is no longer "already in the target language".
  const retranslated = h.waitUntil(() => rowsOf(h.rend(), zh).join("\n").includes("【译文】"));
  h.notifications.length = 0;
  await h.run("lang English");
  await retranslated;
  expect(h.notifications.at(-1)?.msg).toContain("English");
  expect(rowsOf(h.rend(), zh).join("\n")).toContain("【译文】");
  expect(captured.length).toBe(1); // exactly the one call triggered by `lang`
});
