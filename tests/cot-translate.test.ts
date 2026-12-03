import { test, expect, afterAll } from "bun:test";
import { loadConfig, DEFAULT_SYSTEM_PROMPT, type Config } from "../src/config";
import { translateCot, TranslationError } from "../src/translate";
import {
  key,
  wrapText,
  displayWidth,
  createThinkingRenderer,
  type TranslateState,
} from "../src/render";

interface CapturedBody {
  model?: string;
  messages?: { role?: string; content?: string }[];
  stream?: boolean;
  temperature?: number;
}
interface Captured {
  url: string;
  body: CapturedBody;
  headers: Record<string, string>;
}

const captured: Captured[] = [];
let successCalls = 0;

// Deterministic OpenAI-compatible mock server. Routes are selected by URL path
// so each behavior (success / 500 / malformed / slow) has its own endpoint.
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith("/err/chat/completions")) {
      return new Response("boom", { status: 500, statusText: "Internal Server Error" });
    }
    if (pathname.endsWith("/malformed/chat/completions")) {
      return Response.json({});
    }
    if (pathname.endsWith("/slow/chat/completions")) {
      await Bun.sleep(200); // genuine delay: a real fetch aborted by platform AbortSignal.timeout; fake timers cannot drive this clock
      return Response.json({ choices: [{ message: { content: "late" } }] });
    }
    const raw = await request.text();
    const body = JSON.parse(raw) as CapturedBody;
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    successCalls++;
    captured.push({ url: request.url, body, headers });
    return Response.json({
      choices: [
        {
          message: {
            content: "【译文】" + String(body.messages?.[1]?.content ?? "").slice(0, 60),
          },
        },
      ],
    });
  },
});

const base = `http://127.0.0.1:${server.port}`;

afterAll(() => server.stop(true));

function cfg(over: Record<string, string> = {}): Config {
  return loadConfig({
    OMP_COT_TRANSLATE_BASE_URL: base + "/v1",
    OMP_COT_TRANSLATE_MODEL: "echo",
    OMP_COT_TRANSLATE_API_KEY: "k",
    ...over,
  });
}

function lastCapture(): Captured {
  return captured[captured.length - 1];
}

async function throwsAsync(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}

function rowWidth(row: string): number {
  let w = 0;
  for (const ch of row) w += displayWidth(ch);
  return w;
}

// Check 1: correct OpenAI-compatible request and exact translation output.
test("translateCot sends the expected request and returns the translation", async () => {
  captured.length = 0;
  const c = cfg();
  const out = await translateCot("Let me analyze the parser bug", c, AbortSignal.timeout(c.timeoutMs));
  expect(out).toBe("【译文】Let me analyze the parser bug");
  const cap = lastCapture();
  expect(cap.url.endsWith("/v1/chat/completions")).toBe(true);
  expect(cap.body.stream).toBe(false);
  expect(cap.body.model).toBe("echo");
  expect(cap.body.temperature).toBe(0.3);
  expect(cap.body.messages?.[0]?.role).toBe("system");
  expect(cap.body.messages?.[0]?.content).toContain("简体中文 (zh-CN)");
  expect(cap.body.messages?.[1]?.content).toBe("Let me analyze the parser bug");
  expect(cap.headers["authorization"]).toBe("Bearer k");
});

// Check 2: endpoint normalization and defaults.
test("loadConfig normalizes endpoint and applies defaults", () => {
  const c = loadConfig({
    OMP_COT_TRANSLATE_BASE_URL: "https://x.example/v1/",
    OMP_COT_TRANSLATE_MODEL: "m",
  });
  expect(c.endpoint).toBe("https://x.example/v1/chat/completions");
  expect(c.targetLang).toBe("简体中文 (zh-CN)");
  expect(c.enabled).toBe(true);
  expect(c.configured).toBe(true);
  expect(c.timeoutMs).toBe(20000);

  const full = loadConfig({
    OMP_COT_TRANSLATE_BASE_URL: "https://x.example/v1/chat/completions",
    OMP_COT_TRANSLATE_MODEL: "m",
  });
  expect(full.endpoint).toBe("https://x.example/v1/chat/completions");

  const trailing = loadConfig({
    OMP_COT_TRANSLATE_BASE_URL: "https://x.example/v1/chat/completions/",
    OMP_COT_TRANSLATE_MODEL: "m",
  });
  expect(trailing.endpoint).toBe("https://x.example/v1/chat/completions");

  expect(loadConfig({ OMP_COT_TRANSLATE_MODEL: "m" }).configured).toBe(false);

  const disabled = loadConfig({
    OMP_COT_TRANSLATE_BASE_URL: "x",
    OMP_COT_TRANSLATE_MODEL: "m",
    OMP_COT_TRANSLATE_ENABLED: "off",
  });
  expect(disabled.enabled).toBe(false);
  expect(disabled.configured).toBe(true); // configured is independent of enabled
});

// Check 3a: empty/whitespace COT returns "" with no fetch.
test("empty/whitespace COT returns empty string with no fetch", async () => {
  const before = successCalls;
  expect(await translateCot("   \n  ", cfg(), AbortSignal.timeout(2000))).toBe("");
  expect(successCalls).toBe(before);
});

// Check 3b: empty API key sends no Authorization header.
test("empty API key omits the Authorization header", async () => {
  captured.length = 0;
  const c = cfg({ OMP_COT_TRANSLATE_API_KEY: "" });
  await translateCot("hello", c, AbortSignal.timeout(2000));
  expect(lastCapture().headers["authorization"]).toBeUndefined();
});

// Check 3c: HTTP 500, malformed {}, and timeout all throw.
test("HTTP 500 throws TranslationError", async () => {
  const c = loadConfig({ OMP_COT_TRANSLATE_BASE_URL: base + "/err", OMP_COT_TRANSLATE_MODEL: "m" });
  let isTranslationError = false;
  try {
    await translateCot("x", c, AbortSignal.timeout(2000));
  } catch (err) {
    isTranslationError = err instanceof TranslationError;
  }
  expect(isTranslationError).toBe(true);
});

test("malformed {} throws TranslationError", async () => {
  const c = loadConfig({ OMP_COT_TRANSLATE_BASE_URL: base + "/malformed", OMP_COT_TRANSLATE_MODEL: "m" });
  let isTranslationError = false;
  try {
    await translateCot("x", c, AbortSignal.timeout(2000));
  } catch (err) {
    isTranslationError = err instanceof TranslationError;
  }
  expect(isTranslationError).toBe(true);
});

test("a slow endpoint aborts on timeout", async () => {
  const c = loadConfig({ OMP_COT_TRANSLATE_BASE_URL: base + "/slow", OMP_COT_TRANSLATE_MODEL: "m" });
  expect(await throwsAsync(() => translateCot("x", c, AbortSignal.timeout(50)))).toBe(true);
});

// Check 3d: system prompt substitution + "already in target language" guard.
test("system prompt substitutes the target language and keeps the no-mangling guard", () => {
  const prompt = DEFAULT_SYSTEM_PROMPT.replaceAll("{{TARGET_LANG}}", "日本語");
  expect(prompt).toContain("日本語");
  expect(prompt).not.toContain("{{TARGET_LANG}}");
  expect(prompt).toContain("if the text is already in 日本語, return it verbatim unchanged");
});

// Check 4: wrapText keeps every row within the display width for CJK text.
test("wrapText keeps every CJK row within width", () => {
  const line = "这是一段中文译文测试ABC 123 混合文本，用于验证按显示宽度换行是否正确处理。";
  const rows = wrapText([line], 13);
  expect(rows.length).toBeGreaterThan(1);
  for (const row of rows) expect(rowWidth(row)).toBeLessThanOrEqual(13);
  const multi = wrapText(["第一行中文", "second line", "第三行中文"], 8);
  for (const row of multi) expect(rowWidth(row)).toBeLessThanOrEqual(8);
});

// Check 5: key normalization.
test("key normalizes CRLF and trims", () => {
  expect(key("  a\r\nb  ")).toBe("a\nb");
});

// Renderer: undefined when disabled / no entry; rows reflect live state.
test("createThinkingRenderer returns a rows object reading live state", () => {
  const state: TranslateState = {
    config: cfg(),
    entries: new Map(),
    rerenders: new Set(),
    seenTexts: new Set(),
  };
  const renderer = createThinkingRenderer(state);
  expect(renderer({ text: "hello", requestRender() {} })).toBeUndefined();

  state.config.enabled = false;
  expect(renderer({ text: "hello", requestRender() {} })).toBeUndefined();
  state.config.enabled = true;

  const k = key("hello");
  state.entries.set(k, { status: "done", text: "【译文】hello" });
  const out: unknown = renderer({ text: "hello" });
  const renderRows = (o: unknown): string[] => {
    if (o && typeof o === "object" && "render" in o) {
      const render: unknown = o.render;
      if (typeof render === "function") {
        const result: unknown = render(80);
        return Array.isArray(result) ? result.map(String) : [];
      }
    }
    return [];
  };
  expect(renderRows(out).join("\n")).toContain("【译文】hello");
  expect(renderRows(out).join("\n")).toContain("[COT 译文 →");
  // A repaint of the same rows object sees the updated entry (fresh-state read).
  state.entries.set(k, { status: "error", error: "boom" });
  expect(renderRows(out).join("\n")).toContain("翻译失败: boom");
});

// Translation rows must be drawn in the same dim styling as thinking blocks,
// not the default foreground. Wrapping runs on plain text before styling so
// ANSI escapes never disturb the CJK width math.
test("translation rows use the thinking-block dim styling", () => {
  const state: TranslateState = {
    config: cfg(),
    entries: new Map([[key("hello"), { status: "done", text: "【译文】hello" }]]),
    rerenders: new Set(),
    seenTexts: new Set(),
  };
  const renderer = createThinkingRenderer(state);
  const render = (ctx: unknown, width = 80): string[] => {
    const out: unknown = renderer(ctx);
    const obj = out && typeof out === "object" && "render" in out ? out.render : undefined;
    if (typeof obj !== "function") return [];
    const result: unknown = obj(width);
    return Array.isArray(result) ? result.map(String) : [];
  };

  // Theme available: the host's thinkingText colour function is applied.
  const themed = render({
    text: "hello",
    theme: { fg: (k: string, t: string) => `<${k}>${t}</${k}>` },
  });
  expect(themed.join("\n")).toContain("thinkingText");
  expect(themed.join("\n")).toContain("【译文】hello");

  // No theme: standard faint SGR wraps each non-empty row.
  const plain = render({ text: "hello" });
  expect(plain[0].startsWith("\x1b[2m")).toBe(true);
  expect(plain[0]).toContain("\x1b[22m");
  expect(plain.join("\n")).toContain("[COT 译文 →");
  expect(plain.join("\n")).toContain("【译文】hello");

  // Narrow width: rows stay within width after stripping ANSI, text preserved.
  const narrow = render({ text: "hello" }, 10);
  expect(narrow.length).toBeGreaterThan(1);
  for (const row of narrow) {
    const visible = row.replace(/\x1b\[[0-9;]*m/g, "");
    expect(rowWidth(visible)).toBeLessThanOrEqual(10);
  }
});
