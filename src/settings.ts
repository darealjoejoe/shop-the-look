// Visitor preferences, kept in this browser. index.html reads the theme too (before the
// page paints, so dark mode doesn't flash white), so keep KEY in sync with it.

import { DEFAULT_CURRENCY, isCurrency, type Currency } from "./currencies.ts";
import { setLanguage } from "./i18n.ts";
import { browserLanguage, isLanguage, type Language } from "./languages.ts";

export type Theme = "auto" | "light" | "dark";

export interface Settings {
  theme: Theme;
  /** Currency new looks are priced in. Saved and shared looks keep their own. */
  currency: Currency;
  /** Interface language, also used for item descriptions in new looks. */
  language: Language;
}

const KEY = "shop-the-look:settings:v1";
const DEFAULTS: Omit<Settings, "language"> = { theme: "auto", currency: DEFAULT_CURRENCY };
const THEMES: Theme[] = ["auto", "light", "dark"];

export function getSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Record<keyof Settings, unknown>>;
    return {
      theme: THEMES.includes(raw.theme as Theme) ? (raw.theme as Theme) : DEFAULTS.theme,
      currency: isCurrency(raw.currency) ? raw.currency : DEFAULTS.currency,
      // Until a language is picked, follow the browser's language.
      language: isLanguage(raw.language) ? raw.language : browserLanguage(),
    };
  } catch {
    return { ...DEFAULTS, language: browserLanguage() };
  }
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage blocked (private mode): the choice still applies until the page closes.
  }
  applySettings(next);
  return next;
}

/** Light and dark force a theme; auto follows the device setting. */
export function applySettings(settings: Settings = getSettings()) {
  setLanguage(settings.language);
  const root = document.documentElement;
  if (settings.theme === "auto") delete root.dataset.theme;
  else root.dataset.theme = settings.theme;
}

/** Re-applies settings changed in another tab. */
export function watchSettings(onChange: () => void) {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    applySettings();
    onChange();
  });
}
