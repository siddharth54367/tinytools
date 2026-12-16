import { getStore } from "@netlify/blobs";
import { createRequire } from "node:module";
import { randomInt } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import serverless from "serverless-http";

const require = createRequire(import.meta.url);
const { createApp } = require("../../app.js");
const { readConfig } = require("../../config.js");
const { JsonStore } = require("../../store.js");

const BLOB_KEY = "tinytools.json";
const BLOB_STORE_NAME = "tinytools-pro";
const MAX_WRITE_ATTEMPTS = 4;
const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function requestChangesStoredState(method, pathName) {
  return STATE_CHANGING_METHODS.has(method.toUpperCase()) && (
    pathName === "/contact" ||
    pathName === "/api/favorites" ||
    pathName === "/api/usage" ||
    pathName === "/api/feedback" ||
    pathName === "/admin/tools/update"
  );
}

function toLambdaEvent(request) {
  const url = new URL(request.url);
  const headers = Object.fromEntries(request.headers.entries());
  headers.host = url.host;
  return {
    httpMethod: request.method,
    path: url.pathname,
    rawPath: url.pathname,
    rawUrl: request.url,
    headers,
    queryStringParameters: Object.fromEntries(url.searchParams.entries()),
    body: null,
    isBase64Encoded: false
  };
}

function toWebResponse(result) {
  const headers = new Headers(result.headers || {});
  for (const [name, values] of Object.entries(result.multiValueHeaders || {})) {
    headers.delete(name);
    for (const value of values) headers.append(name, value);
  }
  const body = result.isBase64Encoded
    ? Buffer.from(result.body || "", "base64")
    : result.body || null;
  return new Response(body, { status: result.statusCode || 200, headers });
}

export async function handleRequest(request, options = {}) {
  const {
    blobStore,
    adapter = serverless,
    configOverrides = {}
  } = options;
  const storeOfBlobs = blobStore || getStore(BLOB_STORE_NAME);
  const url = new URL(request.url);
  const requestBody = ["GET", "HEAD"].includes(request.method.toUpperCase())
    ? null
    : Buffer.from(await request.arrayBuffer());
  const contentType = request.headers.get("content-type") || "";
  const binaryBody = contentType.startsWith("multipart/form-data") || contentType.startsWith("application/octet-stream");
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
    let tempDirectory;
    try {
      const stored = await storeOfBlobs.getWithMetadata(BLOB_KEY, {
        consistency: "strong",
        type: "json"
      });
      tempDirectory = mkdtempSync(join(tmpdir(), "tinytools-netlify-"));
      const dataPath = join(tempDirectory, "tinytools.json");
      if (stored?.data) writeFileSync(dataPath, `${JSON.stringify(stored.data)}\n`, { mode: 0o600 });

      const config = readConfig({
        ...configOverrides,
        APP_ENV: configOverrides.APP_ENV || "production",
        ALLOWED_HOSTS: configOverrides.ALLOWED_HOSTS || process.env.ALLOWED_HOSTS || "*.netlify.app,localhost,127.0.0.1",
        JSON_DATA_PATH: dataPath,
        MAX_UPLOAD_BYTES: "4000000"
      });
      const store = new JsonStore(dataPath, join(tempDirectory, "no-legacy-import.db"));
      const app = createApp({ config, store });
      const event = toLambdaEvent(request);
      if (requestBody) {
        event.body = binaryBody ? requestBody.toString("base64") : requestBody.toString("utf8");
        event.isBase64Encoded = binaryBody;
      }

      const response = toWebResponse(await adapter(app)(event, {}));
      if (!requestChangesStoredState(request.method, url.pathname)) return response;

      const writeOptions = stored?.etag ? { onlyIfMatch: stored.etag } : { onlyIfNew: true };
      const result = await storeOfBlobs.setJSON(BLOB_KEY, store.snapshot(), writeOptions);
      if (result.modified) return response;
    } catch (error) {
      console.error("Netlify function request failed:", error);
      return Response.json(
        { error: "The service is temporarily unavailable. Please try again." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    } finally {
      if (tempDirectory) {
        try {
          rmSync(tempDirectory, { recursive: true, force: true });
        } catch (error) {
          console.error("Could not remove temporary Netlify data:", error);
        }
      }
    }

    if (attempt < MAX_WRITE_ATTEMPTS - 1) {
      await new Promise((resolve) => setTimeout(resolve, 10 + randomInt(40)));
    }
  }

  return Response.json(
    { error: "Data changed concurrently. Please retry the request." },
    { status: 503, headers: { "Cache-Control": "no-store" } }
  );
}

export default async function handler(request) {
  return handleRequest(request);
}

export const config = {
  path: ["/", "/*"],
  excludedPath: ["/static/*"],
  preferStatic: true
};
