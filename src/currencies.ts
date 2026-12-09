// Currencies a visitor can shop in. Shared by the settings page and the server, which
// uses `country` to search from that market and `market` to tell the model where to shop.

export const CURRENCIES = {
  USD: { symbol: "$", country: "US", market: "the United States" },
  CAD: { symbol: "$", country: "CA", market: "Canada" },
  GBP: { symbol: "£", country: "GB", market: "the United Kingdom" },
  EUR: { symbol: "€", country: null, market: "the euro area (EU)" },
  AUD: { symbol: "$", country: "AU", market: "Australia" },
  JPY: { symbol: "¥", country: "JP", market: "Japan" },
  KRW: { symbol: "₩", country: "KR", market: "South Korea" },
  CNY: { symbol: "¥", country: "CN", market: "China" },
  VND: { symbol: "₫", country: "VN", market: "Vietnam" },
} as const;

export type Currency = keyof typeof CURRENCIES;

export const DEFAULT_CURRENCY: Currency = "USD";

export function isCurrency(value: unknown): value is Currency {
  return typeof value === "string" && Object.hasOwn(CURRENCIES, value);
}
