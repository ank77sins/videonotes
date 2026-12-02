import { describe, expect, test } from "bun:test";
import {
  CODE_TO_LANGUAGE_LABEL,
  DETECTABLE_LANGUAGES,
  LANGUAGE_NAME_TO_CODE,
  resolveTargetLanguage,
} from "../src/core/config/languages";

describe("resolveTargetLanguage", () => {
  test("blank input defaults to English", () => {
    const resolved = resolveTargetLanguage("");
    expect(resolved).toEqual({ code: "en", label: "English", recognized: true });
    expect(resolveTargetLanguage(undefined).code).toBe("en");
    expect(resolveTargetLanguage(null).code).toBe("en");
  });

  test("language names map to ISO codes", () => {
    expect(resolveTargetLanguage("English").code).toBe("en");
    expect(resolveTargetLanguage("Hindi").code).toBe("hi");
    expect(resolveTargetLanguage("Italian").code).toBe("it");
    expect(resolveTargetLanguage("Turkish").code).toBe("tr");
    expect(resolveTargetLanguage("Vietnamese").code).toBe("vi");
    expect(resolveTargetLanguage("Polish").code).toBe("pl");
  });

  test("names are case-insensitive and keep a friendly label", () => {
    const resolved = resolveTargetLanguage("ITALIAN");
    expect(resolved.code).toBe("it");
    expect(resolved.label).toBe("Italian");
    expect(resolved.recognized).toBe(true);
  });

  test("raw ISO codes pass through", () => {
    expect(resolveTargetLanguage("es").code).toBe("es");
    expect(resolveTargetLanguage("fr").label).toBe("French");
    expect(resolveTargetLanguage("hi").code).toBe("hi");
  });

  test("region codes keep the base language", () => {
    expect(resolveTargetLanguage("zh-CN").code).toBe("zh");
    expect(resolveTargetLanguage("pt-BR").code).toBe("pt");
  });

  test("unknown language names pass through instead of defaulting to English", () => {
    const resolved = resolveTargetLanguage("Klingon");
    expect(resolved.code).toBeNull();
    expect(resolved.label).toBe("Klingon");
    expect(resolved.recognized).toBe(false);
  });

  test("every mapped code has a display label", () => {
    for (const code of Object.values(LANGUAGE_NAME_TO_CODE)) {
      expect(CODE_TO_LANGUAGE_LABEL[code]).toBeTruthy();
    }
  });

  test("detectable languages only include codes the detector knows", () => {
    // Guard against re-adding languages the detector would misread as English.
    for (const code of ["it", "nl", "tr", "pl", "vi", "id"]) {
      expect(DETECTABLE_LANGUAGES.has(code)).toBe(false);
    }
    for (const code of ["en", "hi", "es", "fr", "de", "pt", "ar", "ru", "zh", "ja", "ko", "th"]) {
      expect(DETECTABLE_LANGUAGES.has(code)).toBe(true);
    }
  });
});
