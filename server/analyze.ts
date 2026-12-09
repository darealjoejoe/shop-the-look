import Anthropic from "@anthropic-ai/sdk";

import { CURRENCIES, DEFAULT_CURRENCY, type Currency } from "../src/currencies.ts";
import { DEFAULT_LANGUAGE, LANGUAGES, type Language } from "../src/languages.ts";

export interface LookItem {
  category: string;
  name: string;
  description: string;
  color: string;
  brand: string;
  match: "exact" | "similar";
  price: number;
  currency: string;
  retailer: string;
  url: string;
  /** Approximate center of the item in the photo, as % of width and height. */
  x: number;
  y: number;
}

export interface Look {
  summary: string;
  currency: string;
  total: number;
  items: LookItem[];
}

export type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

const MODEL = "claude-sonnet-5-5";
const MAX_TURNS = 8;
// Web searches allowed per photo, across all turns. Each search costs about $0.01 plus input tokens.
const MAX_SEARCHES = 20;

const SYSTEM = `You are a fashion stylist and personal shopper.
You receive one outfit photo (inspiration image, street style, or a model wearing a look).

1. Identify every visible clothing item and accessory, top to bottom: outerwear, tops, bottoms, dresses, shoes, bags, jewelry, belts, hats, eyewear, and so on. Skip items you cannot see.
2. For each item, use web search to find a product someone can buy today. You have at most ${MAX_SEARCHES} searches in total, so plan for about one per item and look the next item up rather than retrying one item many times. Prefer the exact product when the brand is identifiable ("exact"); otherwise find the closest similar piece at a mainstream retailer ("similar").
3. Take the price, retailer and product URL from the search results. Never invent a URL or a price: if you cannot confirm a price, pick another product you can confirm.
4. For each item, give x and y: the approximate center of that item in the photo, as percentages of the image width and height (0,0 is the top-left corner, 100,100 the bottom-right). These place a tag on the photo, so point at the item itself.
5. Use the currency named in the request for every item, and prefer retailers that sell in that market. If a product is only listed in another currency, convert its price to the requested currency at a current exchange rate. Set total to the sum of the item prices.

When done, call submit_look exactly once with the full list. Do not write the list as text.`;

const submitLookTool: Anthropic.Beta.BetaTool = {
  name: "submit_look",
  description: "Submit the finished shoppable breakdown of the outfit.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["summary", "currency", "total", "items"],
    properties: {
      summary: { type: "string", description: "One short sentence describing the overall look." },
      currency: { type: "string", description: "ISO 4217 code, e.g. USD." },
      total: { type: "number", description: "Sum of all item prices." },
      items: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "category", "name", "description", "color", "brand",
            "match", "price", "currency", "retailer", "url", "x", "y",
          ],
          properties: {
            category: { type: "string", description: "e.g. Outerwear, Top, Bottom, Shoes, Bag, Jewelry." },
            name: { type: "string", description: "Product name as listed by the retailer." },
            description: { type: "string", description: "Short description of the item as seen in the photo." },
            color: { type: "string" },
            brand: { type: "string" },
            match: { type: "string", enum: ["exact", "similar"] },
            price: { type: "number" },
            currency: { type: "string" },
            retailer: { type: "string" },
            url: { type: "string", description: "Product page URL taken from search results." },
            x: { type: "number", description: "Center of the item in the photo, % of image width (0-100)." },
            y: { type: "number", description: "Center of the item in the photo, % of image height (0-100)." },
          },
        },
      },
    },
  },
};

/** A failure to show the visitor. `code` lets the app show it in the visitor's language. */
export class AnalyzeError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

export interface Progress {
  stage: "identifying" | "searching" | "finishing";
  message: string;
  /** The search text, while searching. */
  query?: string;
  searches: number;
  maxSearches: number;
}

export interface AnalyzeOptions {
  /** Currency to price items in; also decides which market to search. */
  currency?: Currency;
  /** Language for the summary, categories, descriptions and colors. */
  language?: Language;
  onProgress?: (progress: Progress) => void;
  signal?: AbortSignal;
}

export async function analyzeLook(
  client: Anthropic,
  imageBase64: string,
  mediaType: ImageMediaType,
  { currency = DEFAULT_CURRENCY, language = DEFAULT_LANGUAGE, onProgress = () => {}, signal }: AnalyzeOptions = {},
): Promise<Look> {
  const { market, country } = CURRENCIES[currency];
  let searchesShown = 0;
  const report = (stage: Progress["stage"], message: string, query?: string) =>
    onProgress({ stage, message, query, searches: searchesShown, maxSearches: MAX_SEARCHES });

  report("identifying", "Identifying each piece in the photo");

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: mediaType, data: imageBase64 } },
        {
          type: "text",
          text:
            `Shop this look: list every item with a price in ${currency}. I'm shopping from ${market}.` +
            (language === "en"
              ? ""
              : ` Write the summary, categories, descriptions and colors in ${LANGUAGES[language].english}; keep product names, brands and retailers as listed.`),
        },
      ],
    },
  ];

  let searchesUsed = 0;

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    // max_uses applies per request, so pass only what is left of the photo's budget.
    // The API needs at least 1; once the budget is spent the model is told to stop searching.
    const searchesLeft = Math.max(1, MAX_SEARCHES - searchesUsed);
    const stream = client.beta.messages.stream(
      {
        model: MODEL,
        max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "medium" },
        system: SYSTEM,
        tools: [
          {
            type: "web_search_20260209",
            name: "web_search",
            max_uses: searchesLeft,
            ...(country ? { user_location: { type: "approximate" as const, country } } : {}),
          },
          submitLookTool,
        ],
        messages,
      },
      { signal },
    );

    // Report each search as it starts, and when the final list starts being written.
    stream.on("contentBlock", (block) => {
      if (block.type === "server_tool_use" && block.name === "web_search") {
        searchesShown++;
        const query = (block.input as { query?: unknown }).query;
        if (typeof query === "string" && query) report("searching", `Searching “${query}”`, query);
        else report("searching", "Searching retailers");
      }
    });
    stream.on("streamEvent", (event) => {
      if (
        event.type === "content_block_start" &&
        event.content_block.type === "tool_use" &&
        event.content_block.name === "submit_look"
      ) {
        report("finishing", "Putting your list together");
      }
    });

    const response = await stream.finalMessage();

    searchesUsed += response.usage.server_tool_use?.web_search_requests ?? 0;

    if (response.stop_reason === "refusal") {
      throw new AnalyzeError("This image could not be analyzed. Try a different photo.", "refused");
    }

    const submit = response.content.find(
      (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use" && b.name === "submit_look",
    );
    if (submit) {
      if (response.stop_reason === "max_tokens") {
        throw new AnalyzeError("The result was cut off. Please try again.", "cut_off");
      }
      return normalize(submit.input as Look, currency);
    }

    if (response.stop_reason === "pause_turn") {
      // Long server-side search turn: send it back so the server continues it.
      messages.push({ role: "assistant", content: response.content });
      continue;
    }

    // Finished without submitting: ask once more for the tool call.
    messages.push({ role: "assistant", content: response.content });
    messages.push({
      role: "user",
      content: "Do not search any more. Call submit_look now with the items you have found.",
    });
  }

  throw new AnalyzeError("Could not finish analyzing this look. Please try again.", "unfinished");
}

function percent(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value * 10) / 10)) : 50;
}

function normalize(look: Look, currency: Currency): Look {
  const items = look.items
    .filter((i) => Number.isFinite(i.price) && i.price >= 0)
    .map((i) => ({ ...i, x: percent(i.x), y: percent(i.y) }));
  const total = Math.round(items.reduce((sum, i) => sum + i.price, 0) * 100) / 100;
  return { ...look, currency: look.currency || currency, items, total };
}
