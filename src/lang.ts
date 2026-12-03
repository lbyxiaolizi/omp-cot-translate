// Pure, dependency-free heuristic used to skip a redundant translation call when
// the model's chain-of-thought is already written in the target language.
//
// Design / constraints:
// - The target language is a free-form string, so we recognise it by BCP-47-ish
//   language subtags and common names, then map it to a Unicode writing system.
// - Only languages with a *distinctive* script (CJK, Cyrillic, Arabic, Thai,
//   Greek, Hebrew, ...) are decided confidently. Latin-script languages
//   (English/French/German/...) and unrecognised targets are NEVER skipped:
//   telling them apart needs a real language-ID dependency, and skipping too
//   eagerly would silently omit a needed translation.
// - Latin letters are deliberately NOT counted as counter-evidence: COT text
//   naturally contains lots of ASCII code, identifiers, paths and URLs. A
//   Chinese COT full of `loadConfig()` / `src/config.ts` must still be skipped.

export type Script =
  | "han" | "japanese" | "hangul" | "cyrillic"
  | "arabic" | "thai" | "greek" | "hebrew";

const MIN_CHARS = 12; // never decide from a handful of characters

const RE = {
  han: /\p{Script=Han}/gu,
  kana: /\p{Script=Hiragana}|\p{Script=Katakana}/gu,
  hangul: /\p{Script=Hangul}/gu,
  cyrillic: /\p{Script=Cyrillic}/gu,
  arabic: /\p{Script=Arabic}/gu,
  thai: /\p{Script=Thai}/gu,
  greek: /\p{Script=Greek}/gu,
  hebrew: /\p{Script=Hebrew}/gu,
} as const;

const CODE_SCRIPT: Record<string, Script> = {
  zh: "han", ja: "japanese", ko: "hangul",
  ru: "cyrillic", uk: "cyrillic", bg: "cyrillic",
  ar: "arabic", fa: "arabic", ur: "arabic",
  th: "thai", el: "greek", he: "hebrew", iw: "hebrew",
};

// Order matters: Japanese/Korean names precede the generic Han names.
const NAME_SCRIPTS: [Script, string[]][] = [
  ["japanese", ["日本語", "日语", "日文", "にほんご", "japanese"]],
  ["hangul", ["한국어", "韩语", "韓語", "韩文", "한글", "korean"]],
  ["cyrillic", ["русск", "україн", "俄语", "俄語", "russian"]],
  ["arabic", ["العربية", "阿拉伯", "arabic", "فارسی"]],
  ["thai", ["ไทย", "泰语", "泰語", "thai"]],
  ["greek", ["ελλην", "希腊", "希臘", "greek"]],
  ["hebrew", ["עברית", "希伯来", "希伯來", "hebrew"]],
  ["han", ["简体", "簡體", "繁体", "繁體", "中文", "汉语", "漢語", "华语", "華語", "chinese", "mandarin", "cantonese"]],
];

export function resolveTargetScript(targetLang: string): Script | undefined {
  const t = targetLang.toLowerCase();
  // Explicit language subtag, e.g. "(zh-CN)", "ru-RU", "ja".
  const code = t.match(/(?:^|[\s(,])([a-z]{2,3})(?:-[a-z0-9]{2,4})?(?=$|[\s),])/);
  if (code && CODE_SCRIPT[code[1]]) return CODE_SCRIPT[code[1]];
  for (const [script, names] of NAME_SCRIPTS) {
    if (names.some(name => t.includes(name))) return script;
  }
  return undefined;
}

function count(text: string, re: RegExp): number {
  // String.match with a /g regex resets lastIndex, so the shared REs are safe.
  return (text.match(re) ?? []).length;
}

export function isAlreadyTargetLanguage(text: string, targetLang: string): boolean {
  const script = resolveTargetScript(targetLang);
  if (!script) return false;

  const c = {
    han: count(text, RE.han),
    kana: count(text, RE.kana),
    hangul: count(text, RE.hangul),
    cyrillic: count(text, RE.cyrillic),
    arabic: count(text, RE.arabic),
    thai: count(text, RE.thai),
    greek: count(text, RE.greek),
    hebrew: count(text, RE.hebrew),
  };
  const sum = c.han + c.kana + c.hangul + c.cyrillic + c.arabic + c.thai + c.greek + c.hebrew;

  let own = 0;
  switch (script) {
    case "han":
      // Kana/Hangul means Japanese/Korean prose, which still needs translating.
      if (c.kana > 0 || c.hangul > 0) return false;
      own = c.han;
      break;
    case "japanese":
      // Kana is the reliable Japanese marker; kanji alone could be Chinese.
      if (c.kana === 0) return false;
      own = c.kana + c.han;
      break;
    case "hangul": own = c.hangul; break;
    case "cyrillic": own = c.cyrillic; break;
    case "arabic": own = c.arabic; break;
    case "thai": own = c.thai; break;
    case "greek": own = c.greek; break;
    case "hebrew": own = c.hebrew; break;
  }

  // Latin is intentionally excluded from `sum` (see header). Only other
  // distinctive scripts count as evidence that the COT is a different language.
  const competing = sum - own;
  return own >= MIN_CHARS && own > competing;
}
