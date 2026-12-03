// Pure translation backend: no omp imports. Uses the process-wide global fetch
// (omp installs PI_PROXY on it at startup).

import type { Config } from "./config";

export class TranslationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranslationError";
  }
}

// Narrow the untrusted response body without `any`. `in`-checks narrow unknown
// to a record whose field is itself unknown, so no unchecked cast is needed.
function readMessageContent(data: unknown): unknown {
  if (!data || typeof data !== "object" || !("choices" in data)) return undefined;
  const choices = data.choices;
  if (!Array.isArray(choices) || choices.length === 0) return undefined;
  const first: unknown = choices[0];
  if (!first || typeof first !== "object" || !("message" in first)) return undefined;
  const message = first.message;
  if (!message || typeof message !== "object" || !("content" in message)) return undefined;
  return message.content;
}

export async function translateCot(
  text: string,
  config: Config,
  signal: AbortSignal,
): Promise<string> {
  if (text.trim() === "") return "";

  const body = {
    model: config.model,
    messages: [
      {
        role: "system",
        content: config.systemPrompt.replaceAll("{{TARGET_LANG}}", config.targetLang),
      },
      { role: "user", content: text },
    ],
    stream: false,
    temperature: 0.3,
  };

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) headers["Authorization"] = `Bearer ${config.apiKey}`;

  const res = await fetch(config.endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new TranslationError(`HTTP ${res.status} ${res.statusText}`);

  const data: unknown = await res.json();
  const out = readMessageContent(data);
  if (typeof out !== "string") {
    throw new TranslationError("malformed response: missing choices[0].message.content");
  }
  return out;
}
