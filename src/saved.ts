// Saved looks live in this browser's localStorage: no account or database, and
// reopening one needs no new analysis. Each keeps a small thumbnail of the photo.

import { cleanLook } from "./share.ts";
import type { Look } from "./types.ts";

export interface SavedLook {
  id: string;
  savedAt: number;
  look: Look;
  thumb: string; // small JPEG data URL, or "" when there was no photo (e.g. a shared link)
}

const KEY = "shop-the-look:saved:v1";
const MAX_SAVED = 50;
const THUMB_SIDE = 480;

export function loadSaved(): SavedLook[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry): SavedLook[] => {
      const look = cleanLook(entry?.look);
      if (!look || typeof entry.id !== "string") return [];
      const thumb =
        typeof entry.thumb === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(entry.thumb)
          ? entry.thumb
          : "";
      return [{ id: entry.id, savedAt: Number(entry.savedAt) || 0, look, thumb }];
    });
  } catch {
    return []; // storage blocked (private mode) or corrupt
  }
}

/**
 * Writes the list, dropping the oldest looks if the browser runs out of space.
 * Returns false when nothing could be stored.
 */
function store(list: SavedLook[]): boolean {
  let items = list.slice(0, MAX_SAVED);
  while (items.length > 0) {
    try {
      localStorage.setItem(KEY, JSON.stringify(items));
      return true;
    } catch {
      items = items.slice(0, -1);
    }
  }
  try {
    localStorage.setItem(KEY, "[]");
  } catch {
    // storage unavailable
  }
  return false;
}

export function getSaved(id: string): SavedLook | undefined {
  return loadSaved().find((s) => s.id === id);
}

/** Saves a look, newest first. Returns its id, or null when the browser can't store it. */
export async function saveLook(look: Look, photo = ""): Promise<string | null> {
  const entry: SavedLook = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    savedAt: Date.now(),
    look,
    thumb: photo ? await makeThumb(photo).catch(() => "") : "",
  };
  const ok = store([entry, ...loadSaved()]);
  return ok && loadSaved().some((s) => s.id === entry.id) ? entry.id : null;
}

export function removeSaved(id: string) {
  store(loadSaved().filter((s) => s.id !== id));
}

async function makeThumb(dataUrl: string): Promise<string> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const scale = Math.min(1, THUMB_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.7);
}
