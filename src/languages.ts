// Languages the app is offered in. Shared by the settings page and the server, which
// tells the model which language to describe items in (`english` is used in the prompt).

export const LANGUAGES = {
  en: { name: "English", english: "English" },
  es: { name: "Español", english: "Spanish" },
  fr: { name: "Français", english: "French" },
  ko: { name: "한국어", english: "Korean" },
  ja: { name: "日本語", english: "Japanese" },
  zh: { name: "中文", english: "Simplified Chinese" },
  vi: { name: "Tiếng Việt", english: "Vietnamese" },
} as const;

export type Language = keyof typeof LANGUAGES;

export const DEFAULT_LANGUAGE: Language = "en";

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && Object.hasOwn(LANGUAGES, value);
}

/** The visitor's browser language if the app offers it, otherwise English. */
export function browserLanguage(): Language {
  for (const tag of navigator.languages ?? [navigator.language]) {
    const code = tag.toLowerCase().split("-")[0];
    if (isLanguage(code)) return code;
  }
  return DEFAULT_LANGUAGE;
}
