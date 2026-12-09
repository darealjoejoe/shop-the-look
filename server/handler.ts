import type { IncomingMessage, ServerResponse } from "node:http";
import Anthropic from "@anthropic-ai/sdk";
import { analyzeLook, AnalyzeError, type ImageMediaType } from "./analyze.ts";
import { clientIp, takeAnalysis } from "./rateLimit.ts";
import { DEFAULT_CURRENCY, isCurrency } from "../src/currencies.ts";
import { DEFAULT_LANGUAGE, isLanguage } from "../src/languages.ts";

const MAX_BODY_BYTES = 12 * 1024 * 1024;
const DATA_URL = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/=]+)$/;

// Load ANTHROPIC_API_KEY from .env when present; variables already set in the shell win.
try {
  process.loadEnvFile();
} catch {
  // no .env file
}

let client: Anthropic | undefined;

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new AnalyzeError("Image is too large.", "bad_image");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Sites allowed to call this API from another domain, e.g. the static frontend:
// ALLOWED_ORIGINS=https://shop-the-look-web.onrender.com (comma-separated for several).
const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean),
);

function applyCors(req: IncomingMessage, res: ServerResponse) {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  res.setHeader("Vary", "Origin");
}

/**
 * Handles GET /health and POST /api/analyze. Returns false when the request is not for
 * these routes.
 */
export async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const path = req.url?.split("?")[0] ?? "";
  if (path !== "/health" && path !== "/api/analyze") return false;

  applyCors(req, res);
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return true;
  }

  // Used by the frontend to wake the server early, and by hosts as a health check.
  if (path === "/health") {
    res.setHeader("Cache-Control", "no-store");
    send(res, 200, { ok: true });
    return true;
  }

  if (req.method !== "POST") {
    send(res, 405, { error: "Method not allowed" });
    return true;
  }

  // Until the analysis starts, problems are plain JSON errors with a status code.
  // After that the response is a stream of JSON lines (NDJSON):
  //   {"type":"progress",...}  repeated while it works
  //   {"type":"result","look":{...}} or {"type":"error","error":"..."} at the end
  let streaming = false;
  const abort = new AbortController();

  try {
    const { image, currency, language } = JSON.parse(await readBody(req)) as {
      image?: string;
      currency?: unknown;
      language?: unknown;
    };
    const match = typeof image === "string" ? DATA_URL.exec(image) : null;
    if (!match) {
      send(res, 400, { error: "Upload a JPEG, PNG, GIF or WebP image.", code: "bad_image" });
      return true;
    }
    const limit = takeAnalysis(clientIp(req));
    if (!limit.ok) {
      res.setHeader("Retry-After", String(limit.retryAfterSeconds));
      send(res, 429, { error: limit.error, code: limit.code, limit: limit.limit });
      return true;
    }
    client ??= new Anthropic();

    res.writeHead(200, {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no", // ask proxies not to hold the stream back
    });
    streaming = true;
    // Visitor closed the page: stop the analysis so it isn't billed to the end.
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    const line = (data: unknown) => {
      if (!res.writableEnded) res.write(JSON.stringify(data) + "\n");
    };

    const look = await analyzeLook(client, match[2], match[1] as ImageMediaType, {
      currency: isCurrency(currency) ? currency : DEFAULT_CURRENCY,
      language: isLanguage(language) ? language : DEFAULT_LANGUAGE,
      onProgress: (progress) => line({ type: "progress", ...progress }),
      signal: abort.signal,
    });
    line({ type: "result", look });
    res.end();
  } catch (err) {
    if (abort.signal.aborted) {
      res.end();
      return true;
    }
    const { status, error, code } = describeError(err);
    if (streaming) {
      res.end(JSON.stringify({ type: "error", error, code }) + "\n");
    } else {
      send(res, status, { error, code });
    }
  }
  return true;
}

/** `code` lets the app show the message in the visitor's language. */
function describeError(err: unknown): { status: number; error: string; code: string } {
  if (err instanceof AnalyzeError) return { status: 422, error: err.message, code: err.code };
  if (err instanceof SyntaxError) return { status: 400, error: "Invalid request body.", code: "bad_request" };
  if (err instanceof Anthropic.AuthenticationError) {
    return { status: 500, error: "Server is missing a valid ANTHROPIC_API_KEY.", code: "config" };
  }
  if (err instanceof Anthropic.RateLimitError) {
    return { status: 429, error: "Too many requests. Please wait a moment and try again.", code: "busy" };
  }
  if (err instanceof Anthropic.APIError) {
    console.error("Anthropic API error", err.status, err.message);
    return { status: 502, error: "The analysis service failed. Please try again.", code: "service" };
  }
  console.error(err);
  return { status: 500, error: "Something went wrong.", code: "unknown" };
}
