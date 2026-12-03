// Pure configuration module: no omp imports.

export interface Config {
  baseUrl: string;
  apiKey: string;
  model: string;
  targetLang: string;
  enabled: boolean;
  timeoutMs: number;
  systemPrompt: string;
  endpoint: string; // resolved chat/completions URL
  configured: boolean; // baseUrl + model present; independent of `enabled`
}

// {{TARGET_LANG}} is substituted at call time so runtime language changes take
// effect. The "already in {{TARGET_LANG}} return verbatim" clause is the guard
// that avoids mangling COT that is already in the target language. The free-form
// placeholder is what makes any language ("全语言可选") work with no enumeration.
export const DEFAULT_SYSTEM_PROMPT =
  "You are a translation engine. Translate the following model chain-of-thought text into {{TARGET_LANG}}. Rules: preserve code, identifiers, file paths, URLs, numbers, and markup verbatim; keep the original paragraph and line structure; if the text is already in {{TARGET_LANG}}, return it verbatim unchanged; output ONLY the translated text with no preamble, notes, or surrounding quotes.";

const DEFAULT_TARGET_LANG = "简体中文 (zh-CN)";
const DEFAULT_TIMEOUT_MS = 20000;

// parseFlag-style: 1/true/yes/on/y (case-insensitive) => true; any other
// non-empty value => false; unset or whitespace-only => fallback.
function parseFlag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const v = value.trim().toLowerCase();
  if (v === "") return fallback;
  return v === "1" || v === "true" || v === "yes" || v === "on" || v === "y";
}

function parseTimeout(value: string | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  const n = Number.parseInt(value.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS;
}

function normalizeEndpoint(baseUrl: string): string {
  return /\/chat\/completions\/?$/.test(baseUrl)
    ? baseUrl.replace(/\/$/, "")
    : baseUrl.replace(/\/+$/, "") + "/chat/completions";
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const baseUrl = (env.OMP_COT_TRANSLATE_BASE_URL ?? "").trim();
  const apiKey = env.OMP_COT_TRANSLATE_API_KEY ?? "";
  const model = (env.OMP_COT_TRANSLATE_MODEL ?? "").trim();
  const targetLang = (env.OMP_COT_TRANSLATE_TARGET_LANG ?? "").trim() || DEFAULT_TARGET_LANG;
  const enabled = parseFlag(env.OMP_COT_TRANSLATE_ENABLED, true);
  const timeoutMs = parseTimeout(env.OMP_COT_TRANSLATE_TIMEOUT_MS);

  const rawPrompt = env.OMP_COT_TRANSLATE_SYSTEM_PROMPT;
  const systemPrompt = rawPrompt && rawPrompt.trim() !== "" ? rawPrompt : DEFAULT_SYSTEM_PROMPT;

  const endpoint = normalizeEndpoint(baseUrl);
  const configured = baseUrl.trim() !== "" && model.trim() !== "";

  return {
    baseUrl,
    apiKey,
    model,
    targetLang,
    enabled,
    timeoutMs,
    systemPrompt,
    endpoint,
    configured,
  };
}
