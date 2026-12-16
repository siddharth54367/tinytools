"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { test } = require("node:test");

function memoryBlobStore() {
  let value = null;
  let etag = null;
  let writeConflict = false;
  return {
    getWithMetadata: async (_key, options) => {
      assert.equal(options.consistency, "strong");
      assert.equal(options.type, "json");
      return value === null ? null : { data: structuredClone(value), etag };
    },
    setJSON: async (_key, next, options) => {
      if (writeConflict) {
        writeConflict = false;
        value = {
          ...structuredClone(value),
          usage_logs: [{
            id: value.next_ids.usage_logs,
            tool_name: "Character Counter",
            used_at: "2026-01-01T00:00:00+00:00"
          }],
          next_ids: { ...value.next_ids, usage_logs: value.next_ids.usage_logs + 1 }
        };
        etag = `"${crypto.randomUUID()}"`;
      }
      if (options.onlyIfNew && value !== null) return { modified: false };
      if (options.onlyIfMatch && options.onlyIfMatch !== etag) return { modified: false };
      value = structuredClone(next);
      etag = `"${crypto.randomUUID()}"`;
      return { modified: true, etag };
    },
    seedConflict() {
      writeConflict = true;
    },
    snapshot() {
      return structuredClone(value);
    }
  };
}

function request(method, route, body) {
  return new Request(`https://tinytools.netlify.app${route}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

const configOverrides = {
  APP_ENV: "test",
  SECRET_KEY: "netlify-test-secret-key-with-at-least-32-characters",
  ADMIN_SECRET: "",
  ALLOWED_HOSTS: "",
  CORS_ORIGINS: ""
};

async function loadHandler() {
  return import("../netlify/functions/server.mjs");
}

test("Netlify handler renders the root and serves the original API route", async () => {
  const { handleRequest } = await loadHandler();
  const blobs = memoryBlobStore();
  const options = { blobStore: blobs, configOverrides };
  const home = await handleRequest(request("GET", "/"), options);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Everything you need/i);
  const catalog = await handleRequest(request("GET", "/api/tools"), options);
  assert.equal(catalog.status, 200);
  assert.equal((await catalog.json()).tools.length, 21);
  assert.equal(blobs.snapshot(), null);
});

test("Netlify handler persists JSON mutations in Blobs across function invocations", async () => {
  const { handleRequest } = await loadHandler();
  const blobs = memoryBlobStore();
  const options = { blobStore: blobs, configOverrides };
  const submitted = await handleRequest(
    request("POST", "/api/feedback", { message: "Remember me", rating: 4 }),
    options
  );
  assert.equal(submitted.status, 201);
  assert.equal(blobs.snapshot().feedback[0].message, "Remember me");

  const nextInvocation = await handleRequest(request("GET", "/healthz"), options);
  assert.equal(nextInvocation.status, 200);
  assert.equal(blobs.snapshot().feedback.length, 1);
});

test("Netlify handler retries conditional Blob writes after a concurrent update", async () => {
  const { handleRequest } = await loadHandler();
  const blobs = memoryBlobStore();
  const options = { blobStore: blobs, configOverrides };
  const initialized = await handleRequest(
    request("POST", "/api/feedback", { message: "Initial record", rating: 5 }),
    options
  );
  assert.equal(initialized.status, 201);
  blobs.seedConflict();
  const response = await handleRequest(request("POST", "/api/usage", { tool_name: "Word Counter" }), options);
  assert.equal(response.status, 200);
  assert.equal(blobs.snapshot().usage_logs.length, 2);
  assert.deepEqual(new Set(blobs.snapshot().usage_logs.map((entry) => entry.tool_name)), new Set(["Character Counter", "Word Counter"]));
});
