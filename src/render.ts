// Pure display renderer: no omp imports. Returns a rows object (extension render)
// that omp appends below each visible thinking block.

import type { Config } from "./config";

export type Entry = { status: "pending" | "done" | "error"; text?: string; error?: string };

export interface TranslateState {
  config: Config; // mutable; updated by /cot-translate
  entries: Map<string, Entry>; // key = normalized COT text
  rerenders: Set<() => void>; // requestRender callbacks
  seenTexts: Set<string>; // all finalized COT texts (for re-translation)
}

// Normalization shared by enqueue() and the renderer, so their keys always match.
export const key = (t: string): string => t.replace(/\r\n/g, "\n").trim();

// East-Asian-wide / CJK code points occupy two terminal cells; everything else one.
export function displayWidth(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) || // Hangul Jamo
    (cp >= 0x2e80 && cp <= 0x303e) || // CJK radicals / symbols
    (cp >= 0x3040 && cp <= 0x33ff) || // Kana, CJK symbols
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Ext A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified
    (cp >= 0xa000 && cp <= 0xa4cf) || // Yi
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK compatibility
    (cp >= 0xfe10 && cp <= 0xfe6f) || // vertical forms
    (cp >= 0xff00 && cp <= 0xff60) || // fullwidth forms
    (cp >= 0xffe0 && cp <= 0xffe6) || // fullwidth signs
    (cp >= 0x1f300 && cp <= 0x1faff) || // emoji
    (cp >= 0x20000 && cp <= 0x3fffd) // CJK Ext B+
  ) {
    return 2;
  }
  return 1;
}

// Greedy wrap by display width so every returned row is <= width (rows wider
// than width would otherwise be cut by the renderer). A single code point whose
// width exceeds `width` is emitted on its own row (unavoidable).
export function wrapText(lines: string[], width: number): string[] {
  const w = Math.max(1, Math.floor(width));
  const rows: string[] = [];
  for (const line of lines) {
    for (const segment of String(line).split("\n")) {
      let row = "";
      let rowWidth = 0;
      for (const ch of segment) {
        const cw = displayWidth(ch);
        if (row !== "" && rowWidth + cw > w) {
          rows.push(row);
          row = "";
          rowWidth = 0;
        }
        row += ch;
        rowWidth += cw;
      }
      rows.push(row);
    }
  }
  return rows;
}

// The canvas node paints ANSI-aware rows: wrap plain text first (so our CJK
// width math stays correct), then dim each row afterwards.
const DIM_OPEN = "\x1b[2m";
const DIM_RESET = "\x1b[22m";

function faintRow(row: string): string {
  if (row === "") return "";
  return `${DIM_OPEN}${row}${DIM_RESET}`;
}

// Prefer the host theme's `thinkingText` colour — exactly what thinking blocks
// use. Fall back to the standard faint SGR if the theme shape is unavailable.
function makeRowStyler(theme: unknown): (row: string) => string {
  if (theme && typeof theme === "object" && "fg" in theme && typeof theme.fg === "function") {
    const fg = theme.fg as (key: string, text: string) => string;
    return (row: string): string => {
      if (row === "") return "";
      try {
        const styled: unknown = fg.call(theme, "thinkingText", row);
        return typeof styled === "string" ? styled : faintRow(row);
      } catch {
        return faintRow(row);
      }
    };
  }
  return faintRow;
}

export function createThinkingRenderer(state: TranslateState) {
  return (context: unknown, themeArg?: unknown): unknown => {
    // Host callback argument; narrow the fields we consume at runtime.
    const rr =
      context && typeof context === "object" && "requestRender" in context
        ? context.requestRender
        : undefined;
    if (typeof rr === "function") {
      // Bound the set: a fresh closure per draw must not grow forever.
      if (state.rerenders.size > 64) state.rerenders.clear();
      state.rerenders.add(rr as () => void); // verified callable above
    }
    const theme =
      (context && typeof context === "object" && "theme" in context ? context.theme : undefined) ??
      themeArg;
    const styleRow = makeRowStyler(theme);
    if (!state.config.configured || !state.config.enabled) return undefined;
    const text =
      context && typeof context === "object" && "text" in context && typeof context.text === "string"
        ? context.text
        : "";
    const k = key(text);
    if (!k) return undefined;
    if (!state.entries.has(k)) return undefined; // not enqueued yet / still-streaming partial

    // Compute rows inside render() so a repaint (whether requestRender() re-invokes
    // the renderer or only repaints this rows object) always reflects live state.
    return {
      render: (width: number): string[] => {
        const e = state.entries.get(k);
        if (!e) return [];
        const label = `[COT 译文 → ${state.config.targetLang}]`;
        const lines =
          e.status === "done"
            ? [label, ...String(e.text ?? "").split("\n")]
            : e.status === "pending"
              ? [`${label} 翻译中…`]
              : [`${label} 翻译失败: ${e.error ?? ""}`];
        return wrapText(lines, width).map(styleRow);
      },
    };
  };
}
