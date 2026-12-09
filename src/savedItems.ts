// Saved items: single pieces bookmarked from any look, kept in this browser like saved
// looks. Each keeps a small picture cropped from the photo around the item's tag.

import { cleanItem } from "./share.ts";
import type { LookItem } from "./types.ts";

export interface SavedItem {
  /** Identifies the product, so the same piece isn't saved twice. */
  key: string;
  savedAt: number;
  item: LookItem;
  /** Summary of the look it came from. */
  from: string;
  /** Square JPEG data URL cropped from the photo, or "" when there was no photo. */
  thumb: string;
}

const KEY = "shop-the-look:items:v1";
const MAX_ITEMS = 100;
const CROP_SIDE = 240; // pixels of the saved picture
const CROP_SHARE = 0.4; // crop size, as a share of the photo's shorter side
const JPEG = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;

/** The product link when there is one, otherwise name and retailer. */
export function itemKey(item: LookItem): string {
  return (item.url || `${item.name}|${item.retailer}`).slice(0, 400);
}

export function loadItems(): SavedItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry): SavedItem[] => {
      const item = cleanItem(entry?.item, "USD");
      if (!item) return [];
      return [
        {
          key: itemKey(item),
          savedAt: Number(entry.savedAt) || 0,
          item,
          from: typeof entry.from === "string" ? entry.from.slice(0, 300) : "",
          thumb: typeof entry.thumb === "string" && JPEG.test(entry.thumb) ? entry.thumb : "",
        },
      ];
    });
  } catch {
    return []; // storage blocked (private mode) or corrupt
  }
}

/** Keys of all saved items, for marking bookmarks in a result. */
export function savedKeys(): Set<string> {
  return new Set(loadItems().map((s) => s.key));
}

/** Writes the list, dropping the oldest items if the browser runs out of space. */
function store(list: SavedItem[]): boolean {
  let entries = list.slice(0, MAX_ITEMS);
  while (entries.length > 0) {
    try {
      localStorage.setItem(KEY, JSON.stringify(entries));
      return true;
    } catch {
      entries = entries.slice(0, -1);
    }
  }
  try {
    localStorage.setItem(KEY, "[]");
  } catch {
    // storage unavailable
  }
  return false;
}

/** Saves an item, newest first. Returns false when the browser can't store it. */
export async function saveItem(item: LookItem, from: string, photo = ""): Promise<boolean> {
  const key = itemKey(item);
  const entry: SavedItem = {
    key,
    savedAt: Date.now(),
    item: { ...item, description: "" },
    from,
    // Only crop when we know where the item is (older looks have no positions).
    thumb: photo && item.x !== undefined ? await cropAround(photo, item).catch(() => "") : "",
  };
  const ok = store([entry, ...loadItems().filter((s) => s.key !== key)]);
  return ok && loadItems().some((s) => s.key === key);
}

export function removeItem(key: string) {
  store(loadItems().filter((s) => s.key !== key));
}

/** A square crop of the photo centered on the item's tag. */
async function cropAround(dataUrl: string, item: LookItem): Promise<string> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const side = Math.round(Math.min(w, h) * CROP_SHARE);
  const cx = ((item.x ?? 50) / 100) * w;
  const cy = ((item.y ?? 50) / 100) * h;
  // Keep the square inside the photo.
  const left = Math.min(Math.max(0, cx - side / 2), w - side);
  const top = Math.min(Math.max(0, cy - side / 2), h - side);
  const out = Math.min(CROP_SIDE, side);
  const canvas = document.createElement("canvas");
  canvas.width = out;
  canvas.height = out;
  canvas.getContext("2d")!.drawImage(img, left, top, side, side, 0, 0, out, out);
  return canvas.toDataURL("image/jpeg", 0.75);
}
