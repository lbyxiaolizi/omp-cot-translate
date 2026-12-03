# omp-cot-translate

> [简体中文](./README.zh-CN.md)

An [omp](https://github.com/can1357/oh-my-pi) extension that translates the model's
chain-of-thought (COT — omp "thinking" blocks) into a target language and shows the
translation **below** each visible thinking block.

The translation is **display-only**: the original COT text, the persisted session
history, `/copy`, session resume, and the model's context are never modified. The
renderer only paints supplemental rows under the thinking block.

Translation is performed by a separate OpenAI chat-completions-compatible LLM
endpoint (`POST <base>/chat/completions`). **Your COT text is sent to that
third-party endpoint** — configure only a server you trust (a self-hosted Ollama /
LM Studio / vLLM instance, or your own gateway), and treat the API key accordingly.

## Install

Two paths:

- **As a plugin (persistent):**
  ```sh
  omp plugin link .            # from this repo root (dev / local install)
  # or
  omp plugin install <git-url-or-npm-package>
  ```
- **One-off dev shortcut:**
  ```sh
  omp --extension ./src/index.ts
  ```

## Configuration

Configuration is via environment variables. omp **auto-loads `.env` files** (in
order, for keys not already set) from: `<project>/.env`, `~/.omp/agent/.env`,
`~/.omp/.env`, and `~/.env`. So you can put these in `~/.omp/agent/.env` for a
global setup, or in your project's `.env` for a per-project setup.

| Variable | Meaning | Default |
| --- | --- | --- |
| `OMP_COT_TRANSLATE_BASE_URL` | OpenAI-compatible API root (e.g. `https://api.openai.com/v1`). A URL already ending in `/chat/completions` is used as-is. | `""` (required) |
| `OMP_COT_TRANSLATE_API_KEY` | Bearer key. Empty ⇒ no `Authorization` header (for keyless local endpoints). | `""` |
| `OMP_COT_TRANSLATE_MODEL` | Model id sent in the request body. | `""` (required) |
| `OMP_COT_TRANSLATE_TARGET_LANG` | Free-form target language. | `简体中文 (zh-CN)` |
| `OMP_COT_TRANSLATE_ENABLED` | `1`/`true`/`yes`/`on` ⇒ on, else off. Unset ⇒ on. | on |
| `OMP_COT_TRANSLATE_TIMEOUT_MS` | Per-call timeout in milliseconds. | `20000` |
| `OMP_COT_TRANSLATE_SYSTEM_PROMPT` | Optional full system-prompt override. `{{TARGET_LANG}}` is substituted at call time. | built-in translation prompt |

`OMP_COT_TRANSLATE_BASE_URL` and `OMP_COT_TRANSLATE_MODEL` are both required;
without either, the plugin is inert (it shows one startup warning, draws nothing,
and makes no network calls). `OMP_COT_TRANSLATE_ENABLED` is independent of these,
so a session that started disabled can be enabled with `/cot-translate on`.

### Any language

The target language is a **free-form string** — "全语言可选". Any language name or
code works because it is embedded directly into the translation system prompt.
Examples: `简体中文 (zh-CN)`, `日本語`, `English`, `Français`, `Deutsch`, `한국어`,
`Español`, `ru-RU`, `繁體中文`, etc. Set it via `OMP_COT_TRANSLATE_TARGET_LANG`
or change it live with `/cot-translate lang <free text>` (which re-translates the
already-visible COT into the new language).

## `/cot-translate` command

| Subcommand | Effect |
| --- | --- |
| `/cot-translate` | Show status: on/off, language, endpoint, model, cache size. |
| `/cot-translate on` | Enable (and translate COT seen so far). |
| `/cot-translate off` | Disable (clear translations; no new translation lines). |
| `/cot-translate lang <text>` | Set the target language to any free-form string and re-translate visible COT. |
| `/cot-translate test <text>` | Translate `<text>` once and show the result (connectivity check). |

## Notes

- If the COT is **already in the target language**, no translation call is made
  and no translation row is drawn for it. Detection is a dependency-free
  heuristic based on the target language's writing system (CJK, Cyrillic, Arabic,
  Thai, Greek, Hebrew, …). Latin-script languages (English/French/German/…) and
  unrecognised targets are **never** skipped — they cannot be distinguished
  reliably without a language-ID dependency, so we translate rather than risk
  silently omitting a translation. `/cot-translate test` still always issues a
  call (it is an explicit connectivity check).
- With `--hide-thinking` / `hideThinkingBlock: true`, thinking blocks are not
  drawn, so the renderer is never called and **no translation appears** for them.
  This is expected, not an error.
- One translation call is made per finalized thinking block (deduped). Calls are
  non-streaming, time-bounded, and aborted on session shutdown; failures are shown
  inline as an error line and logged, never crashing the session.
- Changing the language or turning translation off/on invalidates the cache so
  visible COT is re-translated correctly.
- Translation rows use the thinking block's own dim `thinkingText` colour, so
  they read as supplemental COT rather than ordinary assistant prose.
