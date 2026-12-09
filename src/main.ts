import "./style.css";

import { getSaved, loadSaved, removeSaved, saveLook } from "./saved.ts";
import { itemKey, loadItems, removeItem, saveItem, savedKeys } from "./savedItems.ts";
import { CURRENCIES, type Currency } from "./currencies.ts";
import { currentLanguage, hasText, t, type TextKey } from "./i18n.ts";
import { LANGUAGES, type Language } from "./languages.ts";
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
      <button class="link" id="reset" data-t="nav.newLook" hidden></button>
      <a class="nav-link" href="#/shop" data-route="shop" data-t="nav.shop"></a>
      <a class="nav-link" href="#/saved" data-route="saved"><span data-t="nav.saved"></span><span id="saved-count"></span></a>
      <a class="nav-link" href="#/about" data-route="about" data-t="nav.about"></a>
      <a class="nav-link nav-icon" href="#/settings" data-route="settings" data-t-label="nav.settings">
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
          <path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>
        </svg>
      </a>
    </nav>
  </header>
  <main>
    <section class="page home" data-page="home">
      <div class="hero">
        <h1 class="headline" data-t="home.headline"></h1>
        <p class="muted lead" data-t="home.lead"></p>
        <a class="btn" href="#/shop" data-t="uploadLook"></a>
      </div>
      <ol class="steps">
        <li><span class="cat">01</span><p data-t="home.step1"></p></li>
        <li><span class="cat">02</span><p data-t="home.step2"></p></li>
        <li><span class="cat">03</span><p data-t="home.step3"></p></li>
      </ol>
    </section>

    <section class="page about" data-page="about" hidden>
      <p class="label" data-t="about.label"></p>
      <h1 class="headline">Shop The Look</h1>
      <p data-t="about.p1"></p>
      <p data-t="about.p2"></p>
      <p data-t="about.p3"></p>
      <p class="hint" data-t="about.privacy"></p>
      <a class="btn" href="#/shop" data-t="about.cta"></a>
    </section>

    <section class="page" data-page="shop" id="view" hidden></section>

    <section class="page shared" data-page="look" id="shared" hidden></section>

    <section class="page" data-page="saved" id="saved" hidden></section>

    <section class="page settings" data-page="settings" id="settings" hidden></section>
  </main>
  <input type="file" id="file" accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.heic,.heif" hidden />
`;

/** Fills in the fixed page text (header, home, about) in the current language. */
function translateShell() {
  app.querySelectorAll<HTMLElement>("[data-t]").forEach((el) => {
    el.textContent = t(el.dataset.t as TextKey);
  });
  app.querySelectorAll<HTMLElement>("[data-t-label]").forEach((el) => {
    const text = t(el.dataset.tLabel as TextKey);
    el.setAttribute("aria-label", text);
    el.title = text;
  });
}

const view = app.querySelector<HTMLElement>("#view")!;
const fileInput = app.querySelector<HTMLInputElement>("#file")!;
const resetBtn = app.querySelector<HTMLButtonElement>("#reset")!;

type Route = "home" | "shop" | "about" | "look" | "saved" | "settings";
let route: Route = "home";

let busy = false;
let hasLook = false; // a look is loading or shown in the shop view
let run = 0; // bumps on every new look, so stale responses are ignored
let lastImage = ""; // the photo being analyzed, kept so TRY AGAIN can reuse it
let shown: { look: Look; image: string } | null = null; // the result on screen, redrawn on language change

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
    return new Intl.NumberFormat(currentLanguage(), { style: "currency", currency }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

function showUpload() {
  busy = false;
  hasLook = false;
  shown = null;
  run++;
  updateReset();
  view.innerHTML = `
    <section class="upload" id="drop" tabindex="0" role="button" aria-label="${esc(t("upload.aria"))}">
      <p class="label">${t("uploadLook")}</p>
      <p class="muted">${t("upload.drop")}</p>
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
  return `<figure class="photo"><div class="frame"><img src="${imageUrl}" alt="${esc(alt)}" /></div></figure>`;
}

function showLayout(imageUrl: string, panel: string) {
  view.innerHTML = `
    <section class="look">
      ${photoFigure(imageUrl, t("alt.uploaded"))}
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
  frame.setAttribute("aria-label", t("tags.toggle"));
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
    <p class="label">${t("waking.label")}</p>
    <div class="progress"><span></span></div>
    <p class="muted">${t("waking.text")}</p>
  `;
}

function loadingPanel(): string {
  return `
    <p class="label">${t("loading.label")}</p>
    <div class="progress"><span></span></div>
    <p class="status" id="status">${t("loading.status")}</p>
    <p class="hint" id="count">${t("loading.hint")}</p>
    <ol class="log" id="log"></ol>
  `;
}

/**
 * A failure with a message meant for the visitor. `code` (sent by the server, or set
 * here) picks the translated text; `message` is the English fallback.
 */
class AnalysisFailed extends Error {
  code: string;
  vars: Record<string, string | number>;

  constructor(message: string, code = "", vars: Record<string, string | number> = {}) {
    super(message);
    this.code = code;
    this.vars = vars;
  }

  /** Builds the error from a server error body: { error, code, limit? }. */
  static from(data: { error?: unknown; code?: unknown; limit?: unknown }): AnalysisFailed {
    const vars: Record<string, number> = typeof data.limit === "number" ? { limit: data.limit } : {};
    return new AnalysisFailed(
      typeof data.error === "string" ? data.error : t("error.failed"),
      typeof data.code === "string" ? data.code : "",
      vars,
    );
  }

  /** The message in the visitor's language when the code is known. */
  text(): string {
    const key = `error.${this.code}`;
    return this.code && hasText(key) ? t(key, this.vars) : this.message;
  }
}

interface ProgressUpdate {
  stage: "identifying" | "searching" | "finishing";
  message: string;
  query?: string;
  searches: number;
  maxSearches: number;
}

function progressText(update: ProgressUpdate): string {
  if (update.stage === "identifying") return t("progress.identifying");
  if (update.stage === "finishing") return t("progress.finishing");
  return update.query ? t("progress.searching", { query: update.query }) : t("progress.searchingRetailers");
}

const LOG_LINES = 6;

/** Moves the current step into the done list and shows the new one. */
function showProgress(update: ProgressUpdate) {
  const status = view.querySelector<HTMLElement>("#status");
  const count = view.querySelector<HTMLElement>("#count");
  const log = view.querySelector<HTMLOListElement>("#log");
  if (!status || !count || !log) return;

  const message = progressText(update);
  if (status.dataset.started && status.textContent !== message) {
    const done = document.createElement("li");
    done.textContent = status.textContent;
    log.prepend(done);
    while (log.children.length > LOG_LINES) log.lastElementChild?.remove();
  }
  status.dataset.started = "1";
  status.textContent = message;
  if (update.searches > 0) {
    count.textContent = t("progress.count", { n: update.searches, max: update.maxSearches });
  }
}

/**
 * Reads the analysis response. The server streams progress lines (NDJSON) and ends with
 * a result or an error; anything that fails before the analysis starts is plain JSON.
 */
async function readAnalysis(res: Response, isCurrent: () => boolean): Promise<Look> {
  const type = res.headers.get("Content-Type") ?? "";
  if (!type.includes("ndjson") || !res.body) {
    const data = await res.json().catch(() => ({ code: "unknown" }));
    if (!res.ok || !data.items) throw AnalysisFailed.from(data);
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
      else if (msg.type === "error") throw AnalysisFailed.from(msg);
    }
  }
  throw new AnalysisFailed(t("error.closed"));
}

/** `canRetry` offers TRY AGAIN with the same photo, for failures after it was read. */
function errorPanel(message: string, canRetry = false): string {
  return `
    <p class="label">${t("error.label")}</p>
    <p class="muted">${esc(message)}</p>
    <div class="actions">
      ${canRetry ? `<button class="btn" data-action="retry-same">${t("error.tryAgain")}</button>` : ""}
      <button class="btn" data-action="retry-new">${t("error.tryAnother")}</button>
    </div>
  `;
}

type PanelMode = "live" | "shared" | "saved";

const BOOKMARK_ICON = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 3.5h12v17l-6-4.5-6 4.5z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

/** Bookmark toggle for one item; filled when the item is in saved items. */
function bookmarkButton(attr: string, saved: boolean): string {
  const label = saved ? t("bookmark.remove") : t("bookmark.add");
  return `<button class="bookmark" ${attr} aria-pressed="${saved}" aria-label="${esc(label)}" title="${esc(label)}">${BOOKMARK_ICON}</button>`;
}

function resultPanel(look: Look, mode: PanelMode = "live"): string {
  if (look.items.length === 0) {
    return `
      <p class="label">${t("result.noItems")}</p>
      <p class="muted">${t("result.noItemsText")}</p>
    `;
  }
  const keys = savedKeys();
  const rows = look.items
    .map((item, index) => {
      const url = safeUrl(item.url);
      const meta = [item.brand, item.color].filter(Boolean).map(esc).join(" · ");
      return `
        <li class="item" data-index="${index}">
          <div class="item-top">
            <span class="cat">${esc(item.category.toUpperCase())}</span>
            <span class="item-marks">
              ${item.match === "exact" ? `<span class="tag exact">${t("result.exact")}</span>` : `<span class="tag">${t("result.similar")}</span>`}
              ${bookmarkButton(`data-bookmark="${index}"`, keys.has(itemKey(item)))}
            </span>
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
            ${url ? `<a class="link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${t("result.view")}</a>` : ""}
          </div>
        </li>`;
    })
    .join("");

  const prefix = mode === "shared" ? `${t("result.shared")} · ` : mode === "saved" ? `${t("result.savedLook")} · ` : "";
  return `
    <p class="label">${prefix}${t("result.items", { n: look.items.length })}</p>
    <p class="muted summary">${esc(look.summary)}</p>
    <ul class="items">${rows}</ul>
    <div class="total">
      <span>${t("result.total")}</span>
      <span>${money(look.total, look.currency)}</span>
    </div>
    <div class="actions">
      ${mode !== "saved" ? `<button class="btn" data-action="save">${t("result.save")}</button>` : ""}
      ${mode !== "shared" ? `<button class="btn" data-action="share">${t("result.share")}</button>` : ""}
      ${mode === "shared" ? `<a class="btn" href="#/shop">${t("result.shopOwn")}</a>` : ""}
      ${mode === "saved" ? `<button class="btn" data-action="remove">${t("result.remove")}</button>` : ""}
    </div>
    <p class="hint">${t("result.pricesNote")}</p>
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
    alert(t("error.notImage"));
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
        isHeic(file) ? t("error.heic") : t("error.unreadable"),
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
      setPanel(errorPanel(t("error.serverDown"), true));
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
      body: JSON.stringify({ image, currency: getSettings().currency, language: currentLanguage() }),
    });
    look = await readAnalysis(res, () => id === run);
    panel = resultPanel(look);
  } catch (err) {
    panel = errorPanel(err instanceof AnalysisFailed ? err.text() : t("error.network"), true);
  }

  if (id !== run) return;
  busy = false;
  setPanel(panel);
  if (look) showResult(look, image, false);
}

/** Shows a finished result; `redraw` re-renders it in place (after a language change). */
function showResult(look: Look, image: string, redraw: boolean) {
  shown = { look, image };
  if (redraw) showLayout(image, resultPanel(look));
  addPhotoTags(view, look);
  bindActions(view, look, { photo: image });
}

/** Wires up the SAVE / SHARE / REMOVE buttons under a result. */
function bindActions(container: HTMLElement, look: Look, opts: { photo?: string; savedId?: string }) {
  const flash = (button: HTMLButtonElement, text: string, back: string) => {
    button.textContent = text;
    setTimeout(() => (button.textContent = back), 2000);
  };

  const share = container.querySelector<HTMLButtonElement>('[data-action="share"]');
  share?.addEventListener("click", async () => {
    if ((await shareLook(look)) === "copied") flash(share, t("result.copied"), t("result.share"));
  });

  // Toggles: SAVE LOOK -> SAVED, and clicking SAVED takes it back out.
  const save = container.querySelector<HTMLButtonElement>('[data-action="save"]');
  let savedId: string | null = null;
  save?.addEventListener("click", async () => {
    if (savedId) {
      removeSaved(savedId);
      savedId = null;
      save.textContent = t("result.save");
    } else {
      save.disabled = true;
      savedId = await saveLook(look, opts.photo);
      save.disabled = false;
      if (savedId) save.textContent = t("result.saved");
      else flash(save, t("result.couldntSave"), t("result.save"));
    }
    updateSavedCount();
  });

  const remove = container.querySelector<HTMLButtonElement>('[data-action="remove"]');
  remove?.addEventListener("click", () => {
    if (opts.savedId) removeSaved(opts.savedId);
    updateSavedCount();
    location.hash = "#/saved";
  });

  container.querySelectorAll<HTMLButtonElement>("[data-bookmark]").forEach((button) => {
    const item = look.items[Number(button.dataset.bookmark)];
    if (!item) return;
    button.addEventListener("click", async () => {
      if (button.getAttribute("aria-pressed") === "true") {
        removeItem(itemKey(item));
        setBookmark(button, false);
      } else {
        button.disabled = true;
        const ok = await saveItem(item, look.summary, opts.photo);
        button.disabled = false;
        setBookmark(button, ok);
      }
      updateSavedCount();
    });
  });
}

function setBookmark(button: HTMLButtonElement, saved: boolean) {
  const label = saved ? t("bookmark.remove") : t("bookmark.add");
  button.setAttribute("aria-pressed", String(saved));
  button.setAttribute("aria-label", label);
  button.title = label;
}

const savedView = app.querySelector<HTMLElement>("#saved")!;
const savedCount = app.querySelector<HTMLElement>("#saved-count")!;

function updateSavedCount() {
  const count = loadSaved().length + loadItems().length;
  savedCount.textContent = count ? ` (${count})` : "";
}

/** LOOKS | ITEMS switch at the top of the saved page. */
function savedTabs(active: "looks" | "items"): string {
  const tab = (name: "looks" | "items", href: string, label: string, count: number) =>
    `<a class="tab${name === active ? " active" : ""}" href="${href}"${name === active ? ' aria-current="page"' : ""}>${label} (${count})</a>`;
  return `
    <nav class="tabs">
      ${tab("looks", "#/saved", t("saved.tabLooks"), loadSaved().length)}
      ${tab("items", "#/saved/items", t("saved.tabItems"), loadItems().length)}
    </nav>`;
}

function showSavedList() {
  const list = loadSaved();
  if (list.length === 0) {
    savedView.innerHTML = `
      <div class="saved-list">
        ${savedTabs("looks")}
        <p class="muted">${t("saved.empty")}</p>
        <a class="btn" href="#/shop">${t("uploadLook")}</a>
      </div>
    `;
    return;
  }
  const cards = list
    .map(
      (s) => `
        <li>
          <a class="card" href="#/saved/${encodeURIComponent(s.id)}">
            ${s.thumb ? `<img src="${s.thumb}" alt="" loading="lazy" />` : `<div class="card-blank">${t("saved.noPhoto")}</div>`}
            <p class="card-title">${esc(s.look.summary || t("saved.untitled"))}</p>
            <p class="muted">${t("result.items", { n: s.look.items.length })} · ${money(s.look.total, s.look.currency)}</p>
            <p class="hint">${new Date(s.savedAt).toLocaleDateString(currentLanguage())}</p>
          </a>
        </li>`,
    )
    .join("");
  savedView.innerHTML = `
    <div class="saved-list">
      ${savedTabs("looks")}
      <p class="hint">${t("saved.kept")}</p>
      <ul class="cards">${cards}</ul>
    </div>
  `;
}

function showSavedItems() {
  const items = loadItems();
  if (items.length === 0) {
    savedView.innerHTML = `
      <div class="saved-list">
        ${savedTabs("items")}
        <p class="muted">${t("items.empty")}</p>
      </div>
    `;
    return;
  }
  // Link each item back to a saved look that contains it, when there is one.
  const looks = loadSaved();
  const rows = items
    .map((s, index) => {
      const url = safeUrl(s.item.url);
      const meta = [s.item.brand, s.item.color].filter(Boolean).map(esc).join(" · ");
      const look = looks.find((l) => l.look.items.some((i) => itemKey(i) === s.key));
      const from = s.from
        ? look
          ? `<a class="from" href="#/saved/${encodeURIComponent(look.id)}">${esc(t("items.from", { look: s.from }))}</a>`
          : `<span class="from">${esc(t("items.from", { look: s.from }))}</span>`
        : "";
      return `
        <li class="saved-item">
          ${s.thumb ? `<img class="crop" src="${s.thumb}" alt="" loading="lazy" />` : `<div class="crop crop-blank">${esc(s.item.category.toUpperCase())}</div>`}
          <div class="saved-item-body">
            <div class="item-top">
              <span class="cat">${esc(s.item.category.toUpperCase())}</span>
              ${bookmarkButton(`data-unsave="${index}"`, true)}
            </div>
            <div class="item-main">
              <div>
                <p class="name">${esc(s.item.name)}</p>
                <p class="muted">${meta}</p>
              </div>
              <p class="price">${money(s.item.price, s.item.currency)}</p>
            </div>
            <div class="item-foot">
              <span class="muted">${esc(s.item.retailer)}</span>
              ${url ? `<a class="link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${t("result.view")}</a>` : ""}
            </div>
            ${from}
          </div>
        </li>`;
    })
    .join("");
  savedView.innerHTML = `
    <div class="saved-list">
      ${savedTabs("items")}
      <p class="hint">${t("saved.kept")}</p>
      <ul class="saved-items">${rows}</ul>
    </div>
  `;
  savedView.querySelectorAll<HTMLButtonElement>("[data-unsave]").forEach((button) => {
    button.addEventListener("click", () => {
      const entry = items[Number(button.dataset.unsave)];
      if (entry) removeItem(entry.key);
      updateSavedCount();
      showSavedItems();
    });
  });
}

function showSavedDetail(id: string) {
  const saved = getSaved(id);
  if (!saved) {
    savedView.innerHTML = `
      <div class="saved-list">
        <p class="label">${t("saved.notFound")}</p>
        <p class="muted">${t("saved.notFoundText")}</p>
        <a class="btn" href="#/saved">${t("saved.all")}</a>
      </div>
    `;
    return;
  }
  // Bookmarked items come first; the rest keep their order.
  const keys = savedKeys();
  const look = {
    ...saved.look,
    items: [
      ...saved.look.items.filter((i) => keys.has(itemKey(i))),
      ...saved.look.items.filter((i) => !keys.has(itemKey(i))),
    ],
  };
  savedView.innerHTML = `
    <section class="look">
      ${photoFigure(saved.thumb, t("alt.saved"))}
      <div class="panel">
        <a class="link back" href="#/saved">${t("saved.all")}</a>
        ${resultPanel(look, "saved")}
      </div>
    </section>
  `;
  addPhotoTags(savedView, look);
  bindActions(savedView, look, { savedId: id, photo: saved.thumb });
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
    <p class="label">${t("settings.label")}</p>
    ${choiceGroup("theme", t("settings.appearance"), t("settings.appearanceHint"), [
      ["light", t("settings.light")],
      ["dark", t("settings.dark")],
      ["auto", t("settings.auto")],
    ])}
    ${choiceGroup(
      "currency",
      t("settings.currency"),
      t("settings.currencyHint"),
      Object.entries(CURRENCIES).map(([code, { symbol }]) => [code, `${code} ${symbol}`]),
    )}
    ${choiceGroup(
      "language",
      t("settings.language"),
      t("settings.languageHint"),
      Object.entries(LANGUAGES).map(([code, { name }]) => [code, name]),
    )}
    <p class="hint">${t("settings.kept")}</p>
  `;
  settingsView.querySelectorAll<HTMLInputElement>("input[type=radio]").forEach((input) => {
    input.addEventListener("change", () => {
      if (input.name === "theme") updateSettings({ theme: input.value as Theme });
      if (input.name === "currency") updateSettings({ currency: input.value as Currency });
      if (input.name === "language") {
        updateSettings({ language: input.value as Language });
        retranslate();
      }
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
        <p class="label">${t("saved.notFound")}</p>
        <p class="muted">${t("shared.notFoundText")}</p>
        <a class="btn" href="#/shop">${t("uploadLook")}</a>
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
    else if (hash === "saved/items") showSavedItems();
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

// Keep the count and lists in step when looks or items are saved in another tab.
window.addEventListener("storage", () => {
  updateSavedCount();
  if (location.hash === "#/saved") showSavedList();
  if (location.hash === "#/saved/items") showSavedItems();
});

/**
 * Redraws everything in the current language. Pages that are re-rendered whenever they
 * open (saved, shared) catch up on their own; the shop view is redrawn here.
 */
function retranslate() {
  translateShell();
  if (route === "settings") showSettings();
  if (route === "saved" || route === "look") render();
  if (!busy && !hasLook) showUpload();
  else if (!busy && shown) showResult(shown.look, shown.image, true);
}

// Keep the page in step when settings change in another tab.
watchSettings(retranslate);

applySettings();
translateShell();
showUpload();
updateSavedCount();
render();
void ensureAwake();
