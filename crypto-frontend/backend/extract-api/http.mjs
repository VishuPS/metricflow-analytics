import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Worker } from "node:worker_threads";
import { MAX_PAGES, MAX_ROWS } from "../../src/features/extract/table.ts";
import { authenticate } from "./access.mjs";

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_ACTIVE = 2;
const PROCESSING_MS = 25_000;
const MAX_DISCARD_BYTES = 64 * 1024;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function optionsFrom(query) {
  if (
    [...query.keys()].some(
      (key) =>
        !["page", "firstLine", "lastLine", "header"].includes(key) ||
        query.getAll(key).length > 1,
    )
  )
    throw new ApiError(
      400,
      "INVALID_OPTIONS",
      "Use each supported query parameter once.",
    );

  function number(name, max) {
    const raw = query.get(name);
    if (raw === null) return undefined;
    const value = Number(raw);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value) || value > max)
      throw new ApiError(
        400,
        "INVALID_OPTIONS",
        `${name} must be a whole number from 1 through ${max}.`,
      );
    return value;
  }

  const page = number("page", MAX_PAGES) ?? 1;
  const firstLine = number("firstLine", MAX_ROWS);
  const lastLine = number("lastLine", MAX_ROWS);
  const header = query.get("header") ?? "first";
  if (
    (firstLine === undefined) !== (lastLine === undefined) ||
    firstLine > lastLine ||
    !["first", "none"].includes(header)
  ) {
    throw new ApiError(
      400,
      "INVALID_OPTIONS",
      "Supply both source lines in order and choose header=first or header=none.",
    );
  }
  return { page, firstLine, lastLine, header };
}

const actions = new Map([
  ["/v1/extract", "extract"],
  ["/v1/compare", "compare"],
  ["/v1/validate", "validate"],
  ["/v1/convert", "convert"],
  ["/v1/clean", "clean"],
]);

function tooLarge(action) {
  return new ApiError(
    413,
    action === "extract" ? "PDF_TOO_LARGE" : "UPLOAD_TOO_LARGE",
    "The request body size limit is 15 MiB.",
  );
}

async function readUpload(request, action) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw tooLarge(action);
    chunks.push(chunk);
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  if (
    action === "extract" &&
    !Buffer.from(data.buffer, 0, Math.min(bytes, 1024)).includes("%PDF-")
  )
    throw new ApiError(
      422,
      "INVALID_PDF",
      "Provide a PDF in the request body.",
    );
  return data.buffer;
}

async function processUpload(data, action, contentType, options, signal) {
  signal.throwIfAborted();
  const entry =
    action === "extract" ? "./pdf-worker.mjs" : "./dist/data-worker.mjs";
  const worker = new Worker(new URL(entry, import.meta.url), {
    workerData: { data, options, action, contentType },
    transferList: [data],
    resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
    stdout: true,
    stderr: true,
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let deadline;
  let abort;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      deadline = setTimeout(
        () =>
          reject(
            new ApiError(
              504,
              action === "extract"
                ? "EXTRACTION_TIMEOUT"
                : "PROCESSING_TIMEOUT",
              "The file processing deadline was exceeded.",
            ),
          ),
        PROCESSING_MS,
      );
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", () =>
        reject(Error("Worker exited before returning a result.")),
      );
    });
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", abort);
    await worker.terminate();
  }
}

export function createExtractServer({ clients, usage }) {
  let active = 0;
  const server = createServer(
    {
      headersTimeout: 10_000,
      requestTimeout: 20_000,
      connectionsCheckingInterval: 1000,
      keepAliveTimeout: 5000,
      maxHeaderSize: 8192,
    },
    async (request, response) => {
      const requestId = randomUUID();
      response.setHeader("X-Request-Id", requestId);
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      const reply = (status, data) => {
        if (response.destroyed) return;
        if (!request.readableEnded && request.method === "POST") {
          // Small rejected uploads can finish sending without a TCP reset.
          const length = Number(request.headers["content-length"]);
          if (length >= 0 && length <= MAX_DISCARD_BYTES) request.resume();
          else response.setHeader("Connection", "close");
        }
        response.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
        });
        response.end(JSON.stringify({ requestId, ...data }));
      };

      let admitted = false;
      const controller = new AbortController();
      response.once("close", () => controller.abort());
      try {
        if (!request.url?.startsWith("/"))
          throw new ApiError(
            400,
            "INVALID_REQUEST",
            "Use an origin-relative request path.",
          );
        const { pathname, searchParams } = new URL(
          request.url,
          "http://localhost",
        );
        if (pathname === "/healthz" && request.method === "GET")
          return reply(200, { status: "ok" });
        const action = actions.get(pathname);
        if (!action)
          throw new ApiError(404, "NOT_FOUND", "Endpoint not found.");
        if (request.method !== "POST") {
          response.setHeader("Allow", "POST");
          throw new ApiError(
            405,
            "METHOD_NOT_ALLOWED",
            "Use POST to run this operation.",
          );
        }

        const client = authenticate(request.headers.authorization, clients);
        if (!client) {
          response.setHeader("WWW-Authenticate", "Bearer");
          throw new ApiError(
            401,
            "INVALID_API_KEY",
            "Supply a valid Metrillix API key.",
          );
        }
        const contentType = request.headers["content-type"] ?? "";
        const mediaType = contentType.split(";")[0].trim().toLowerCase();
        const expectedType =
          action === "extract" ? "application/pdf" : "multipart/form-data";
        if (
          mediaType !== expectedType ||
          (request.headers["content-encoding"] &&
            request.headers["content-encoding"] !== "identity")
        )
          throw new ApiError(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            action === "extract"
              ? "Send raw PDF bytes with Content-Type: application/pdf."
              : "Send files and options as multipart/form-data.",
          );
        if (Number(request.headers["content-length"]) > MAX_BYTES)
          throw tooLarge(action);
        if (action !== "extract" && searchParams.size)
          throw new ApiError(
            400,
            "INVALID_OPTIONS",
            "Send operation options in form fields.",
          );
        const options =
          action === "extract" ? optionsFrom(searchParams) : undefined;
        if (active >= MAX_ACTIVE) {
          response.setHeader("Retry-After", "3");
          throw new ApiError(
            503,
            "BUSY",
            "All processing slots are busy. Try again shortly.",
          );
        }
        active++;
        admitted = true;
        let quota;
        try {
          quota = await usage.take(
            client,
            request.headers.authorization,
            controller.signal,
          );
        } catch {
          response.setHeader("Retry-After", "10");
          throw new ApiError(
            503,
            "QUOTA_UNAVAILABLE",
            "Usage could not be checked. Try again shortly.",
          );
        }
        response.setHeader("X-RateLimit-Limit", client.dailyLimit);
        response.setHeader("X-RateLimit-Remaining", quota.remaining);
        response.setHeader("X-RateLimit-Reset", quota.resetAt / 1000);
        if (!quota.allowed) {
          response.setHeader(
            "Retry-After",
            Math.max(1, Math.ceil((quota.resetAt - Date.now()) / 1000)),
          );
          throw new ApiError(
            429,
            "DAILY_LIMIT_REACHED",
            "The daily quota resets at midnight UTC.",
          );
        }

        const { status, download, ...result } = await processUpload(
          await readUpload(request, action),
          action,
          contentType,
          options,
          controller.signal,
        );
        if (download && !response.destroyed) {
          const filename = download.filename.replace(/[^A-Za-z0-9._-]/g, "_");
          const encoded = encodeURIComponent(
            download.filename.toWellFormed(),
          ).replace(/['()*]/g, (char) => "%" + char.charCodeAt(0).toString(16));
          response.writeHead(200, {
            "Content-Type": download.mime,
            "Content-Length": download.bytes.byteLength,
            "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encoded}`,
          });
          response.end(download.bytes);
          return;
        }
        reply(status ?? (result.error ? 422 : 200), result);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError) {
          reply(error.status, {
            error: { code: error.code, message: error.message },
          });
        } else {
          const code =
            request.url?.split("?")[0] === "/v1/extract"
              ? "EXTRACTION_FAILED"
              : "PROCESSING_FAILED";
          console.error(JSON.stringify({ requestId, code }));
          reply(500, {
            error: {
              code,
              message: "The service could not complete the request.",
            },
          });
        }
      } finally {
        if (admitted) active--;
      }
    },
  );
  server.maxConnections = 32;
  return server;
}
