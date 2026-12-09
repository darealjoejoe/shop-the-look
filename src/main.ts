import "./style.css";

import { getSaved, loadSaved, removeSaved, saveLook } from "./saved.ts";
import { CURRENCIES, type Currency } from "./currencies.ts";
import { applySettings, getSettings, updateSettings, watchSettings } from "./settings.ts";
import type { Settings, Theme } from "./settings.ts";
import { decodeLook, shareLook } from "./share.ts";
import type { Look } from "./types.ts";

const MAX_SIDE = 1568;

// Backend base URL, set at build time when the frontend is hosted separately.
// Empty means same origin (local dev, or frontend and backend on one server).
const API = (import.meta.env.VITE_API_URL ?? "").replace(/\/$/, "");
const WAKE_TIMEOUT_MS = 120_000;
const WAKE_RETRY_MS = 3_000;

let serverUp = false;
let wakeUp: Promise<boolean> | null = null;

/** Starts waking the backend, or joins an attempt already running. */
function ensureAwake(): Promise<boolean> {
  wakeUp ??= wakeServer().then((ok) => {
    if (!ok) wakeUp = null; // gave up: the next call starts a fresh attempt
    return ok;
  });
  return wakeUp;
}

/**
 * Pings the backend until it answers. A free host puts the backend to sleep when idle,
 * so this starts waking it the moment someone opens any page.
 */
async function wakeServer(): Promise<boolean> {
  const deadline = Date.now() + WAKE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${API}/health`, { cache: "no-store" });
      if (res.ok && (await res.json()).ok === true) {
        serverUp = true;
        return true;
      }
    } catch {
      // Still waking up (or the host answered with its own page): try again.
    }
    await new Promise((r) => setTimeout(r, WAKE_RETRY_MS));
  }
  return false;
}

const app = document.querySelector<HTMLDivElement>("#app")!;

app.innerHTML = `
  <header class="bar">
    <a class="logo" href="#/">SHOP THE LOOK</a>
    <nav class="nav">
      <button class="link" id="reset" hidden>NEW LOOK</button>
      <a class="nav-link" href="#/shop" data-route="shop">SHOP</a>
      <a class="nav-link" href="#/saved" data-route="saved">SAVED<span id="saved-count"></span></a>
      <a class="nav-link" href="#/about" data-route="about">ABOUT</a>
      <a class="nav-link nav-icon" href="#/settings" data-route="settings" aria-label="Settings" title="Settings">
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
          <path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>
        </svg>
      </a>
    </nav>
  </header>
  <main>
    <section class="page home" data-page="home">
      <div class="hero">
        <h1 class="headline">Shop your inspo.</h1>
        <p class="muted lead">Upload an outfit photo to see each piece, its price and where to buy it.</p>
        <a class="btn" href="#/shop">UPLOAD A LOOK</a>
      </div>
      <ol class="steps">
        <li><span class="cat">01</span><p>Upload an inspo photo or a model wearing the fit</p></li>
        <li><span class="cat">02</span><p>Every item is identified, top to bottom</p></li>
        <li><span class="cat">03</span><p>Get prices, retailers and links to shop</p></li>
      </ol>
    </section>

    <section class="page about" data-page="about" hidden>
      <p class="label">ABOUT</p>
      <h1 class="headline">Shop The Look</h1>
      <p>Found an outfit you love on social media, in a magazine or on the street? Shop The Look turns that picture into a shopping list.</p>
      <p>Upload a photo and the app identifies each visible piece: outerwear, tops, bottoms, shoes, bags and accessories. It then searches online retailers for each one. When the brand can be recognized it finds the exact product; otherwise it finds the closest similar piece.</p>
      <p>Each item comes with its price, the retailer and a link to buy, plus a total for the whole look.</p>
      <p class="hint">Prices come from retailer listings found online and may change. Your photo is only used to analyze the look; the app does not save it.</p>
      <a class="btn" href="#/shop">TRY IT</a>
    </section>

    <section class="page" data-page="shop" id="view" hidden></section>

    <section class="page shared" data-page="look" id="shared" hidden></section>

    <section class="page" data-page="saved" id="saved" hidden></section>

    <section class="page settings" data-page="settings" id="settings" hidden></section>
  </main>
  <input type="file" id="file" accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.heic,.heif" hidden />
`;

const view = app.querySelector<HTMLElement>("#view")!;
const fileInput = app.querySelector<HTMLInputElement>("#file")!;
const resetBtn = app.querySelector<HTMLButtonElement>("#reset")!;

type Route = "home" | "shop" | "about" | "look" | "saved" | "settings";
let route: Route = "home";

let busy = false;
let hasLook = false; // a look is loading or shown in the shop view
let run = 0; // bumps on every new look, so stale responses are ignored
let lastImage = ""; // the photo being analyzed, kept so TRY AGAIN can reuse it

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function safeUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

function money(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

function showUpload() {
  busy = false;
  hasLook = false;
  run++;
  updateReset();
  view.innerHTML = `
    <section class="upload" id="drop" tabindex="0" role="button" aria-label="Upload a photo">
      <p class="label">UPLOAD A LOOK</p>
      <p class="muted">Drop an inspo photo here, paste it, or click to choose</p>
      <p class="hint">JPEG · PNG · WEBP</p>
    </section>
  `;
  const drop = view.querySelector<HTMLElement>("#drop")!;
  drop.addEventListener("click", () => fileInput.click());
  drop.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") fileInput.click();
  });
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    const file = e.dataTransfer?.files[0];
    if (file) start(file);
  });
}

function photoFigure(imageUrl: string, alt: string): string {
  if (!imageUrl) return "";
  return `<figure class="photo"><div class="frame"><img src="${imageUrl}" alt="${alt}" /></div></figure>`;
}

function showLayout(imageUrl: string, panel: string) {
  view.innerHTML = `
    <section class="look">
      ${photoFigure(imageUrl, "Uploaded look")}
      <div class="panel">${panel}</div>
    </section>
  `;
}

const TAG_ICON = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M3 12V3h9l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.5" fill="currentColor"/></svg>`;

/**
 * Adds Instagram-style tags to the photo in `container`, one per item with a position.
 * Tapping the photo shows or hides them; tapping a tag jumps to that item in the list.
 */
function addPhotoTags(container: HTMLElement, look: Look) {
  const frame = container.querySelector<HTMLElement>(".photo .frame");
  if (!frame) return;
  const img = frame.querySelector("img")!;

  // Size the frame to the picture itself, so tag positions line up with the photo.
  const fit = () => {
    if (img.naturalWidth) frame.style.setProperty("--ratio", String(img.naturalWidth / img.naturalHeight));
  };
  if (img.complete) fit();
  else img.addEventListener("load", fit, { once: true });

  const placed = look.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.x !== undefined && item.y !== undefined);
  if (placed.length === 0) return;

  const tags = placed
    .map(({ item, index }) => {
      const x = item.x!;
      const y = item.y!;
      const side = x < 20 ? " at-left" : x > 80 ? " at-right" : "";
      const flip = y > 85 ? " above" : "";
      return `
        <button class="ptag${side}${flip}" style="left:${x}%;top:${y}%" data-index="${index}"
          aria-label="${esc(item.category)}: ${esc(item.name)}">${esc(item.category.toUpperCase())}</button>`;
    })
    .join("");

  frame.classList.add("tagged");
  frame.setAttribute("role", "button");
  frame.setAttribute("tabindex", "0");
  frame.setAttribute("aria-label", "Show or hide item tags");
  frame.insertAdjacentHTML(
    "beforeend",
    `<div class="ptags">${tags}</div><span class="tag-hint">${TAG_ICON}</span>`,
  );

  const toggle = () => frame.classList.toggle("show-tags");
  frame.addEventListener("click", (e) => {
    const tag = (e.target as HTMLElement).closest<HTMLElement>(".ptag");
    if (!tag) return toggle();
    const row = container.querySelector<HTMLElement>(`.item[data-index="${tag.dataset.index}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.classList.remove("flash");
    void row.offsetWidth; // restart the highlight if it's tapped twice
    row.classList.add("flash");
  });
  frame.addEventListener("keydown", (e) => {
    if (e.target === frame && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      toggle();
    }
  });
}

function wakingPanel(): string {
  return `
    <p class="label">STARTING UP</p>
    <div class="progress"><span></span></div>
    <p class="muted">Waking up the server. This can take up to a minute, then the analysis starts.</p>
  `;
}

function loadingPanel(): string {
  return `
    <p class="label">ANALYZING LOOK</p>
    <div class="progress"><span></span></div>
    <p class="status" id="status">Identifying each piece and finding where to buy it</p>
    <p class="hint" id="count">This can take a minute.</p>
    <ol class="log" id="log"></ol>
  `;
}

/** An error the server reported, with a message meant for the visitor. */
class AnalysisFailed extends Error {}

interface ProgressUpdate {
  stage: "identifying" | "searching" | "finishing";
  message: string;
  searches: number;
  maxSearches: number;
}

const LOG_LINES = 6;

/** Moves the current step into the done list and shows the new one. */
function showProgress(update: ProgressUpdate) {
  const status = view.querySelector<HTMLElement>("#status");
  const count = view.querySelector<HTMLElement>("#count");
  const log = view.querySelector<HTMLOListElement>("#log");
  if (!status || !count || !log) return;

  if (status.dataset.started && status.textContent !== update.message) {
    const done = document.createElement("li");
    done.textContent = status.textContent;
    log.prepend(done);
    while (log.children.length > LOG_LINES) log.lastElementChild?.remove();
  }
  status.dataset.started = "1";
  status.textContent = update.message;
  if (update.searches > 0) {
    count.textContent = `${update.searches} of up to ${update.maxSearches} searches`;
  }
}

/**
 * Reads the analysis response. The server streams progress lines (NDJSON) and ends with
 * a result or an error; anything that fails before the analysis starts is plain JSON.
 */
async function readAnalysis(res: Response, isCurrent: () => boolean): Promise<Look> {
  const type = res.headers.get("Content-Type") ?? "";
  if (!type.includes("ndjson") || !res.body) {
    const data = await res.json().catch(() => ({ error: "Unexpected response from server." }));
    if (!res.ok || !data.items) throw new AnalysisFailed(data.error ?? "Request failed.");
    return data as Look;
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const text of lines) {
      if (!text.trim()) continue;
      const msg = JSON.parse(text);
      if (msg.type === "progress" && isCurrent()) showProgress(msg as ProgressUpdate);
      else if (msg.type === "result") return msg.look as Look;
      else if (msg.type === "error") throw new AnalysisFailed(msg.error ?? "Request failed.");
    }
  }
  throw new AnalysisFailed("The connection closed before the look was ready. Please try again.");
}

/** `canRetry` offers TRY AGAIN with the same photo, for failures after it was read. */
function errorPanel(message: string, canRetry = false): string {
  return `
    <p class="label">SOMETHING WENT WRONG</p>
    <p class="muted">${esc(message)}</p>
    <div class="actions">
      ${canRetry ? `<button class="btn" data-action="retry-same">TRY AGAIN</button>` : ""}
      <button class="btn" data-action="retry-new">TRY ANOTHER PHOTO</button>
    </div>
  `;
}

type PanelMode = "live" | "shared" | "saved";

function resultPanel(look: Look, mode: PanelMode = "live"): string {
  if (look.items.length === 0) {
    return `
      <p class="label">NO ITEMS FOUND</p>
      <p class="muted">We couldn't spot any clothing in this photo. Try one with a clearer view of the outfit.</p>
    `;
  }
  const rows = look.items
    .map((item, index) => {
      const url = safeUrl(item.url);
      const meta = [item.brand, item.color].filter(Boolean).map(esc).join(" · ");
      return `
        <li class="item" data-index="${index}">
          <div class="item-top">
            <span class="cat">${esc(item.category.toUpperCase())}</span>
            ${item.match === "exact" ? `<span class="tag exact">EXACT</span>` : `<span class="tag">SIMILAR</span>`}
          </div>
          <div class="item-main">
            <div>
              <p class="name">${esc(item.name)}</p>
              <p class="muted">${meta}</p>
            </div>
            <p class="price">${money(item.price, item.currency || look.currency)}</p>
          </div>
          <div class="item-foot">
            <span class="muted">${esc(item.retailer)}</span>
            ${url ? `<a class="link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">VIEW</a>` : ""}
          </div>
        </li>`;
    })
    .join("");

  return `
    <p class="label">${mode === "shared" ? "SHARED LOOK · " : mode === "saved" ? "SAVED LOOK · " : ""}${look.items.length} ITEMS</p>
    <p class="muted summary">${esc(look.summary)}</p>
    <ul class="items">${rows}</ul>
    <div class="total">
      <span>TOTAL</span>
      <span>${money(look.total, look.currency)}</span>
    </div>
    <div class="actions">
      ${mode !== "saved" ? `<button class="btn" data-action="save">SAVE LOOK</button>` : ""}
      ${mode !== "shared" ? `<button class="btn" data-action="share">SHARE THIS LOOK</button>` : ""}
      ${mode === "shared" ? `<a class="btn" href="#/shop">SHOP YOUR OWN LOOK</a>` : ""}
      ${mode === "saved" ? `<button class="btn" data-action="remove">REMOVE</button>` : ""}
    </div>
    <p class="hint">Prices come from retailer listings found online and may change.</p>
  `;
}

/** iPhone photos. Some systems leave the type empty, so the file name is checked too. */
function isHeic(file: File): boolean {
  return /^image\/hei[cf]/.test(file.type) || /\.hei[cf]$/i.test(file.name);
}

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

async function decodeImage(file: File): Promise<Decoded> {
  try {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  } catch {
    // Safari can open HEIC in an <img> even where createImageBitmap can't.
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      close: () => URL.revokeObjectURL(url),
    };
  }
}

/** Converts any readable image (HEIC included) to a downscaled JPEG data URL. */
async function toDataUrl(file: File): Promise<string> {
  const image = await decodeImage(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image.source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    image.close();
  }
}

async function start(file: File) {
  if (busy) return;
  if (!file.type.startsWith("image/") && !isHeic(file)) {
    alert("Please choose an image file.");
    return;
  }
  busy = true;
  hasLook = true;
  const id = ++run;
  updateReset();

  let image: string;
  try {
    image = await toDataUrl(file);
  } catch {
    if (id !== run) return;
    busy = false;
    showLayout(
      "",
      errorPanel(
        isHeic(file)
          ? "This browser can't open HEIC photos. Try Safari, or save the photo as a JPEG and upload that."
          : "This image couldn't be read.",
      ),
    );
    bindRetry();
    return;
  }

  if (id !== run) return;
  await analyze(image, id);
}

/** Sends a prepared photo for analysis and shows the result. Also used by TRY AGAIN. */
async function analyze(image: string, id: number) {
  lastImage = image;

  if (!serverUp) {
    showLayout(image, wakingPanel());
    const up = await ensureAwake();
    if (id !== run) return;
    if (!up) {
      busy = false;
      setPanel(errorPanel("The server didn't respond. Please try again in a minute.", true));
      return;
    }
    setPanel(loadingPanel());
  } else {
    showLayout(image, loadingPanel());
  }

  let panel: string;
  let look: Look | null = null;
  try {
    const res = await fetch(`${API}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image, currency: getSettings().currency }),
    });
    look = await readAnalysis(res, () => id === run);
    panel = resultPanel(look);
  } catch (err) {
    panel = errorPanel(
      err instanceof AnalysisFailed
        ? err.message
        : "Network error. Check your connection and try again.",
      true,
    );
  }

  if (id !== run) return;
  busy = false;
  setPanel(panel);
  if (look) {
    addPhotoTags(view, look);
    bindActions(view, look, { photo: image });
  }
}

/** Wires up the SAVE / SHARE / REMOVE buttons under a result. */
function bindActions(container: HTMLElement, look: Look, opts: { photo?: string; savedId?: string }) {
  const flash = (button: HTMLButtonElement, text: string, back: string) => {
    button.textContent = text;
    setTimeout(() => (button.textContent = back), 2000);
  };

  const share = container.querySelector<HTMLButtonElement>('[data-action="share"]');
  share?.addEventListener("click", async () => {
    if ((await shareLook(look)) === "copied") flash(share, "LINK COPIED", "SHARE THIS LOOK");
  });

  // Toggles: SAVE LOOK -> SAVED, and clicking SAVED takes it back out.
  const save = container.querySelector<HTMLButtonElement>('[data-action="save"]');
  let savedId: string | null = null;
  save?.addEventListener("click", async () => {
    if (savedId) {
      removeSaved(savedId);
      savedId = null;
      save.textContent = "SAVE LOOK";
    } else {
      save.disabled = true;
      savedId = await saveLook(look, opts.photo);
      save.disabled = false;
      if (savedId) save.textContent = "SAVED \u2713";
      else flash(save, "COULDN'T SAVE", "SAVE LOOK");
    }
    updateSavedCount();
  });

  const remove = container.querySelector<HTMLButtonElement>('[data-action="remove"]');
  remove?.addEventListener("click", () => {
    if (opts.savedId) removeSaved(opts.savedId);
    updateSavedCount();
    location.hash = "#/saved";
  });
}

const savedView = app.querySelector<HTMLElement>("#saved")!;
const savedCount = app.querySelector<HTMLElement>("#saved-count")!;

function updateSavedCount() {
  const count = loadSaved().length;
  savedCount.textContent = count ? ` (${count})` : "";
}

function showSavedList() {
  const list = loadSaved();
  if (list.length === 0) {
    savedView.innerHTML = `
      <div class="saved-list">
        <p class="label">SAVED LOOKS</p>
        <p class="muted">Looks you save appear here. They're kept in this browser only.</p>
        <a class="btn" href="#/shop">UPLOAD A LOOK</a>
      </div>
    `;
    return;
  }
  const cards = list
    .map(
      (s) => `
        <li>
          <a class="card" href="#/saved/${encodeURIComponent(s.id)}">
            ${s.thumb ? `<img src="${s.thumb}" alt="" loading="lazy" />` : `<div class="card-blank">NO PHOTO</div>`}
            <p class="card-title">${esc(s.look.summary || "Saved look")}</p>
            <p class="muted">${s.look.items.length} ITEMS · ${money(s.look.total, s.look.currency)}</p>
            <p class="hint">${new Date(s.savedAt).toLocaleDateString()}</p>
          </a>
        </li>`,
    )
    .join("");
  savedView.innerHTML = `
    <div class="saved-list">
      <p class="label">SAVED LOOKS · ${list.length}</p>
      <p class="hint">Kept in this browser only. Prices may have changed since you saved.</p>
      <ul class="cards">${cards}</ul>
    </div>
  `;
}

function showSavedDetail(id: string) {
  const saved = getSaved(id);
  if (!saved) {
    savedView.innerHTML = `
      <div class="saved-list">
        <p class="label">LOOK NOT FOUND</p>
        <p class="muted">It may have been removed, or saved in another browser.</p>
        <a class="btn" href="#/saved">ALL SAVED LOOKS</a>
      </div>
    `;
    return;
  }
  savedView.innerHTML = `
    <section class="look">
      ${photoFigure(saved.thumb, "Saved look")}
      <div class="panel">
        <a class="link back" href="#/saved">ALL SAVED LOOKS</a>
        ${resultPanel(saved.look, "saved")}
      </div>
    </section>
  `;
  addPhotoTags(savedView, saved.look);
  bindActions(savedView, saved.look, { savedId: id });
}

const settingsView = app.querySelector<HTMLElement>("#settings")!;

/** One setting as a row of options. Changes save and apply right away. */
function choiceGroup(name: keyof Settings, title: string, hint: string, options: [string, string][]): string {
  const current = String(getSettings()[name]);
  const choices = options
    .map(
      ([value, label]) => `
        <label class="choice">
          <input type="radio" name="${name}" value="${esc(value)}" ${value === current ? "checked" : ""} />
          <span>${esc(label)}</span>
        </label>`,
    )
    .join("");
  return `
    <fieldset class="setting">
      <legend>${esc(title)}</legend>
      <p class="hint">${esc(hint)}</p>
      <div class="choices">${choices}</div>
    </fieldset>`;
}

function showSettings() {
  settingsView.innerHTML = `
    <p class="label">SETTINGS</p>
    ${choiceGroup("theme", "APPEARANCE", "Auto matches your device's light or dark mode.", [
      ["light", "LIGHT"],
      ["dark", "DARK"],
      ["auto", "AUTO"],
    ])}
    ${choiceGroup(
      "currency",
      "CURRENCY",
      "New looks are priced in this currency, from retailers that sell there. Saved and shared looks keep theirs.",
      Object.entries(CURRENCIES).map(([code, { symbol }]) => [code, `${code} ${symbol}`]),
    )}
    <p class="hint">Settings are kept in this browser.</p>
  `;
  settingsView.querySelectorAll<HTMLInputElement>("input[type=radio]").forEach((input) => {
    input.addEventListener("change", () => {
      if (input.name === "theme") updateSettings({ theme: input.value as Theme });
      if (input.name === "currency") updateSettings({ currency: input.value as Currency });
    });
  });
}

const sharedView = app.querySelector<HTMLElement>("#shared")!;

async function showShared(code: string) {
  sharedView.innerHTML = "";
  const look = await decodeLook(code);
  if (route !== "look") return;
  if (look && look.items.length > 0) {
    sharedView.innerHTML = resultPanel(look, "shared");
    bindActions(sharedView, look, {});
    return;
  }
  sharedView.innerHTML = `
        <p class="label">LOOK NOT FOUND</p>
        <p class="muted">This link is broken or incomplete. Ask for the link again, or shop a look of your own.</p>
        <a class="btn" href="#/shop">UPLOAD A LOOK</a>
      `;
}

function setPanel(html: string) {
  const target = view.querySelector<HTMLElement>(".panel");
  if (target) target.innerHTML = html;
  bindRetry();
}

function bindRetry() {
  view.querySelector('[data-action="retry-new"]')?.addEventListener("click", () => {
    showUpload();
    fileInput.click();
  });
  view.querySelector('[data-action="retry-same"]')?.addEventListener("click", () => {
    if (busy || !lastImage) return;
    busy = true;
    hasLook = true;
    updateReset();
    void analyze(lastImage, ++run);
  });
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  fileInput.value = "";
  if (file) start(file);
});

document.addEventListener("paste", (e) => {
  if (route !== "shop") return;
  const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith("image/"));
  if (file) start(file);
});

resetBtn.addEventListener("click", showUpload);

function updateReset() {
  resetBtn.hidden = !(route === "shop" && hasLook);
}

function render() {
  const hash = location.hash.replace(/^#\/?/, "");
  if (hash.startsWith("look/")) {
    route = "look";
    void showShared(hash.slice("look/".length));
  } else if (hash === "saved" || hash.startsWith("saved/")) {
    route = "saved";
    const id = decodeURIComponent(hash.slice("saved/".length));
    if (hash === "saved") showSavedList();
    else showSavedDetail(id);
  } else {
    route = hash === "shop" || hash === "about" || hash === "settings" ? hash : "home";
    if (route === "settings") showSettings();
  }
  app.querySelectorAll<HTMLElement>("[data-page]").forEach((el) => {
    el.hidden = el.dataset.page !== route;
  });
  app.querySelectorAll<HTMLElement>("[data-route]").forEach((el) => {
    el.classList.toggle("active", el.dataset.route === route);
  });
  updateReset();
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", render);

// Keep the count and list in step when looks are saved in another tab.
window.addEventListener("storage", () => {
  updateSavedCount();
  if (location.hash === "#/saved") showSavedList();
});

// Keep the settings page in step when settings change in another tab.
watchSettings(() => {
  if (route === "settings") showSettings();
});

applySettings();
showUpload();
updateSavedCount();
render();
void ensureAwake();
