// Share links carry the whole result in the address (#/look/<data>), so opening one
// needs no database and no new analysis. The photo is not included.

import type { Look, LookItem } from "./types.ts";

const MAX_ITEMS = 30;
const MAX_TEXT = 300;

// "z" = deflate-compressed JSON, "j" = plain JSON (browsers without CompressionStream).
const COMPRESSED = "z";
const PLAIN = "j";

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function encodeLook(look: Look): Promise<string> {
  // Keep only what the results list shows.
  const slim = {
    summary: look.summary,
    currency: look.currency,
    // Photo positions are dropped too: shared looks don't include the photo.
    items: look.items.map(({ description: _d, x: _x, y: _y, ...item }) => item),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(slim));
  if (typeof CompressionStream === "undefined") return PLAIN + toBase64Url(bytes);
  return COMPRESSED + toBase64Url(await pipe(bytes, new CompressionStream("deflate-raw")));
}

/** Reads a share code back into a Look. Returns null when the link is broken. */
export async function decodeLook(code: string): Promise<Look | null> {
  try {
    const kind = code[0];
    let bytes = fromBase64Url(code.slice(1));
    if (kind === COMPRESSED) bytes = await pipe(bytes, new DecompressionStream("deflate-raw"));
    else if (kind !== PLAIN) return null;
    return cleanLook(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

// Anyone can edit a link, so treat its contents as untrusted and rebuild a clean Look.
function text(value: unknown): string {
  return typeof value === "string" ? value.slice(0, MAX_TEXT) : "";
}

function position(x: unknown, y: unknown): { x?: number; y?: number } {
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
  return ok(x) && ok(y) ? { x, y } : {};
}

/** Rebuilds one item from untrusted data, or null when it has no name. */
export function cleanItem(data: unknown, currency: string): LookItem | null {
  if (!data || typeof data !== "object") return null;
  const i = data as Record<string, unknown>;
  const item: LookItem = {
    category: text(i.category),
    name: text(i.name),
    description: "",
    color: text(i.color),
    brand: text(i.brand),
    match: i.match === "exact" ? "exact" : "similar",
    price: typeof i.price === "number" && Number.isFinite(i.price) && i.price >= 0 ? i.price : 0,
    currency: text(i.currency) || currency,
    retailer: text(i.retailer),
    url: text(i.url),
    ...position(i.x, i.y),
  };
  return item.name ? item : null;
}

export function cleanLook(data: unknown): Look | null {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  if (!Array.isArray(raw.items)) return null;
  const currency = text(raw.currency) || "USD";
  const items = raw.items
    .slice(0, MAX_ITEMS)
    .map((i) => cleanItem(i, currency))
    .filter((i): i is LookItem => i !== null);
  const total = Math.round(items.reduce((sum, i) => sum + i.price, 0) * 100) / 100;
  return { summary: text(raw.summary), currency, total, items };
}

export async function shareUrl(look: Look): Promise<string> {
  const base = location.href.split("#")[0];
  return `${base}#/look/${await encodeLook(look)}`;
}

/**
 * Opens the phone's share sheet when there is one, otherwise copies the link.
 * Returns what happened so the button can say so.
 */
export async function shareLook(look: Look): Promise<"shared" | "copied" | "cancelled" | "failed"> {
  const url = await shareUrl(look);
  if (navigator.share) {
    try {
      await navigator.share({ title: "Shop the Look", text: look.summary, url });
      return "shared";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return "cancelled";
      // Share sheet unavailable here: fall back to copying.
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return "copied";
  } catch {
    window.prompt("Copy this link to share the look:", url);
    return "failed";
  }
}
