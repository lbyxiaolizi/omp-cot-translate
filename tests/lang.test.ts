import { test, expect } from "bun:test";
import { isAlreadyTargetLanguage, resolveTargetScript } from "../src/lang";

const zhCot = "这是一段中文思维链，用来检查解析器的问题：先读取配置项，再对比输出的结果，确认没有异常之后再继续执行。";
const enCot = "Let me analyze the parser bug, read the config, then compare the output before continuing.";
const jaCot = "パーサーのバグを分析して、設定を読み込んでから出力結果を確認します。問題がなければ続行します。";
const koCot = "파서 버그를 분석하고 설정을 읽은 뒤 출력 결과를 확인합니다. 이상이 없으면 계속 진행합니다.";
const ruCot = "Проанализируем ошибку парсера, прочитаем конфигурацию и сравним результат вывода перед продолжением.";

test("resolves distinctive scripts; Latin and unknown targets are not skippable", () => {
  expect(resolveTargetScript("简体中文 (zh-CN)")).toBe("han");
  expect(resolveTargetScript("zh-TW")).toBe("han");
  expect(resolveTargetScript("Chinese")).toBe("han");
  expect(resolveTargetScript("日本語")).toBe("japanese");
  expect(resolveTargetScript("ja-JP")).toBe("japanese");
  expect(resolveTargetScript("한국어")).toBe("hangul");
  expect(resolveTargetScript("ru-RU")).toBe("cyrillic");
  expect(resolveTargetScript("English")).toBeUndefined();
  expect(resolveTargetScript("Français")).toBeUndefined();
  expect(resolveTargetScript("Klingon")).toBeUndefined();
});

test("Chinese COT is skipped for a Chinese target", () => {
  expect(isAlreadyTargetLanguage(zhCot, "简体中文 (zh-CN)")).toBe(true);
});

test("Chinese COT full of ASCII code / paths / URLs is still skipped", () => {
  const mixed = "先检查 src/config.ts 里的 loadConfig()，对比 URL https://x.example/v1 与数值 20000，确认 endpoint 归一化逻辑无误。";
  expect(isAlreadyTargetLanguage(mixed, "简体中文 (zh-CN)")).toBe(true);
});

test("English COT is NOT skipped for a Chinese target", () => {
  expect(isAlreadyTargetLanguage(enCot, "简体中文 (zh-CN)")).toBe(false);
});

test("Japanese / Korean prose is NOT mistaken for Chinese", () => {
  expect(isAlreadyTargetLanguage(jaCot, "简体中文 (zh-CN)")).toBe(false);
  expect(isAlreadyTargetLanguage(koCot, "简体中文 (zh-CN)")).toBe(false);
});

test("Japanese and Korean targets", () => {
  expect(isAlreadyTargetLanguage(jaCot, "日本語")).toBe(true);
  expect(isAlreadyTargetLanguage(zhCot, "日本語")).toBe(false); // no kana -> still Chinese
  expect(isAlreadyTargetLanguage(koCot, "한국어")).toBe(true);
});

test("Cyrillic target", () => {
  expect(isAlreadyTargetLanguage(ruCot, "ru-RU")).toBe(true);
  expect(isAlreadyTargetLanguage(zhCot, "ru-RU")).toBe(false);
});

test("conservative: Latin-script and unknown targets never skip", () => {
  expect(isAlreadyTargetLanguage(enCot, "English")).toBe(false);
  expect(isAlreadyTargetLanguage(zhCot, "English")).toBe(false);
  expect(isAlreadyTargetLanguage(zhCot, "Klingon")).toBe(false);
});

test("short text below the confidence threshold is not skipped", () => {
  expect(isAlreadyTargetLanguage("检查一下", "简体中文 (zh-CN)")).toBe(false);
});
