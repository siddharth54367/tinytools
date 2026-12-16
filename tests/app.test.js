"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { afterEach, beforeEach, test } = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const sharp = require("sharp");
const { createApp } = require("../app");
const { readConfig } = require("../config");
const { JsonStore, JsonStoreError, TOOLS } = require("../store");

let tempDirectory;
let server;
let baseUrl;
let cookieJar;
let app;

beforeEach(async () => {
  tempDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "tinytools-node-test-"));
  const config = readConfig({
    APP_ENV: "test",
    SECRET_KEY: "test-signing-key-with-at-least-32-characters",
    ADMIN_SECRET: "test-admin-secret-with-at-least-32-characters",
    JSON_DATA_PATH: path.join(tempDirectory, "tinytools.json"),
    ALLOWED_HOSTS: "",
    CORS_ORIGINS: "https://allowed.example"
  });
  app = createApp({ config });
  server = await new Promise((resolve) => {
    const listeningServer = app.listen(0, "127.0.0.1", () => resolve(listeningServer));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  cookieJar = new Map();
});

afterEach(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (tempDirectory) await fs.promises.rm(tempDirectory, { recursive: true, force: true });
  server = undefined;
  app = undefined;
});

async function request(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (cookieJar.size) headers.set("Cookie", [...cookieJar].map(([key, value]) => `${key}=${value}`).join("; "));
  const response = await fetch(new URL(url, baseUrl), { ...options, headers });
  const setCookies = response.headers.getSetCookie?.() || [];
  for (const line of setCookies) {
    const [pair, ...attributes] = line.split(";");
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (attributes.some((attribute) => attribute.trim().toLowerCase() === "max-age=0")) cookieJar.delete(name);
    else cookieJar.set(name, value);
  }
  return response;
}

function jsonBody(value, extra = {}) {
  return {
    ...extra,
    headers: { "Content-Type": "application/json", ...(extra.headers || {}) },
    body: JSON.stringify(value)
  };
}

async function imageForm(buffer, filename = "source.png", fields = {}) {
  const form = new FormData();
  form.append("image", new Blob([buffer], { type: "image/png" }), filename);
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return form;
}

test("initializes the JSON store and seeds all 21 real tool routes", async () => {
  const health = await request("/healthz");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", schema_version: "json-v1" });
  const response = await request("/api/tools");
  const { tools } = await response.json();
  assert.equal(tools.length, 21);
  assert.deepEqual(new Set(tools.map((tool) => tool.route)), new Set(TOOLS.map((tool) => tool[5])));
  const document = JSON.parse(await fs.promises.readFile(path.join(tempDirectory, "tinytools.json"), "utf8"));
  assert.equal(document.version, 1);
  assert.equal((await fs.promises.stat(path.join(tempDirectory, "tinytools.json"))).mode & 0o777, 0o600);
});

test("renders pages, every tool, static assets and API documentation", async () => {
  for (const route of ["/", "/tools", "/about", "/contact", "/docs", "/redoc", "/openapi.json"]) {
    const response = await request(route);
    assert.equal(response.status, 200, route);
  }
  for (const [, , , , , route] of TOOLS) {
    const response = await request(route);
    assert.equal(response.status, 200, route);
    assert.match(await response.text(), /toolWorkspace/);
  }
  const icon = await request("/static/images/tinytools-mark.svg");
  assert.equal(icon.status, 200);
  assert.match(await icon.text(), /<svg/);
  assert.equal((await request("/tools/not-a-real-tool")).status, 404);
  assert.equal((await request("/instance/tinytools.json")).status, 404);
  assert.equal((await request("/.env")).status, 404);
  assert.deepEqual(await (await request("/api/not-a-route")).json(), { error: "Endpoint not found." });
});

test("searches and filters the catalog with bounded input", async () => {
  const all = await (await request("/api/tools")).json();
  assert.equal(all.tools.length, 21);
  const math = await (await request("/api/tools?category=Math%20Tools")).json();
  assert.equal(math.tools.length, 2);
  const categories = await (await request("/api/tools/categories")).json();
  assert.equal(categories.categories.length, 6);
  const base64 = await (await request("/api/tools/search?q=base64")).json();
  assert.deepEqual(new Set(base64.tools.map((tool) => tool.name)), new Set(["Base64 Encoder", "Base64 Decoder"]));
  const categorySearch = await (await request("/api/tools/search?q=image&category=Image%20Tools")).json();
  assert.equal(categorySearch.tools.length, 3);
  assert.equal((await request(`/api/tools/search?q=${"x".repeat(101)}`)).status, 422);
  assert.equal((await request(`/api/tools?category=${"x".repeat(61)}`)).status, 422);
});

test("validates and persists favorites, usage and feedback", async () => {
  const browserId = "12345678-1234-5678-1234-567812345678";
  const tools = (await (await request("/api/tools")).json()).tools;
  const toolId = tools[0].id;
  assert.equal((await request("/api/favorites")).status, 422);
  const favorite = { browser_user_id: browserId, tool_id: toolId };
  assert.equal((await request("/api/favorites", jsonBody(favorite, { method: "POST" }))).status, 201);
  assert.equal((await request("/api/favorites", jsonBody(favorite, { method: "POST" }))).status, 201);
  assert.equal((await request("/api/favorites", jsonBody({
    ...favorite,
    browser_user_id: browserId.toUpperCase()
  }, { method: "POST" }))).status, 201);
  assert.equal((await (await request(`/api/favorites?browser_user_id=${browserId}`)).json()).favorites.length, 1);
  assert.equal((await request("/api/favorites", jsonBody({ ...favorite, tool_id: true }, { method: "POST" }))).status, 422);
  assert.equal((await request("/api/favorites", jsonBody({ ...favorite, tool_id: 99999 }, { method: "POST" }))).status, 404);
  assert.equal((await request("/api/favorites?browser_user_id=not-a-uuid")).status, 400);
  assert.equal((await request("/api/favorites", jsonBody({
    ...favorite,
    browser_user_id: browserId.toUpperCase()
  }, { method: "DELETE" }))).status, 200);
  assert.equal((await request("/api/usage", jsonBody({ tool_name: "Word Counter" }, { method: "POST" }))).status, 200);
  assert.equal((await request("/api/usage", jsonBody({ tool_name: "missing" }, { method: "POST" }))).status, 404);
  assert.equal((await request("/api/usage", jsonBody({ tool_name: " " }, { method: "POST" }))).status, 422);
  assert.equal((await request("/api/feedback", jsonBody({ message: "Useful", rating: 5 }, { method: "POST" }))).status, 201);
  assert.equal((await request("/api/feedback", jsonBody({ message: "bad", rating: 6 }, { method: "POST" }))).status, 422);
  assert.equal((await request("/contact", jsonBody({ message: "Contact endpoint", rating: 4 }, { method: "POST" }))).status, 201);
  const data = JSON.parse(await fs.promises.readFile(path.join(tempDirectory, "tinytools.json"), "utf8"));
  assert.equal(data.favorites.length, 0);
  assert.equal(data.usage_logs.length, 1);
  assert.deepEqual(new Set(data.feedback.map((item) => item.rating)), new Set([4, 5]));
});

test("protects the admin dashboard and mutations with session and CSRF checks", async () => {
  assert.equal((await request("/api/statistics")).status, 404);
  const loginPage = await request("/admin");
  const html = await loginPage.text();
  const csrf = html.match(/name="csrf_token" value="([^"]+)"/)?.[1];
  assert.ok(csrf);
  const wrongLogin = await request("/admin", {
    method: "POST",
    body: new URLSearchParams({ secret: "incorrect", csrf_token: csrf }),
    redirect: "manual"
  });
  assert.equal(wrongLogin.status, 401);
  const freshPage = await request("/admin");
  const freshToken = (await freshPage.text()).match(/name="csrf_token" value="([^"]+)"/)?.[1];
  const login = await request("/admin", {
    method: "POST",
    body: new URLSearchParams({ secret: "test-admin-secret-with-at-least-32-characters", csrf_token: freshToken }),
    redirect: "manual"
  });
  assert.equal(login.status, 303);
  assert.equal(login.headers.get("location"), "/admin/dashboard");

  const dashboard = await request("/admin/dashboard");
  const dashboardHtml = await dashboard.text();
  assert.equal(dashboard.status, 200);
  assert.match(dashboardHtml, /Tool management/);
  const adminToken = dashboardHtml.match(/name="csrf_token" value="([^"]+)"/)?.[1];
  assert.ok(adminToken);
  const toolId = (await (await request("/api/tools")).json()).tools[0].id;
  assert.equal((await request("/admin/tools/update", jsonBody(
    { id: toolId, name: "Edited Tool", description: "Updated description" },
    { method: "POST", headers: { "X-CSRF-Token": adminToken } }
  ))).status, 200);
  assert.equal((await request("/admin/tools/update", jsonBody(
    { id: toolId, name: "No token", description: "Description" },
    { method: "POST" }
  ))).status, 400);
  const stats = await (await request("/api/statistics")).json();
  assert.equal(stats.total_usage, 0);
  const logout = await request("/admin/logout", {
    method: "POST",
    body: new URLSearchParams({ csrf_token: adminToken }),
    redirect: "manual"
  });
  assert.equal(logout.status, 303);
  assert.equal((await request("/admin/dashboard", { redirect: "manual" })).status, 303);
});

test("disables admin endpoints when no server-side secret is configured", async () => {
  const disabledConfig = readConfig({
    APP_ENV: "test",
    ADMIN_SECRET: "",
    SECRET_KEY: "test-signing-key-with-at-least-32-characters",
    JSON_DATA_PATH: path.join(tempDirectory, "no-admin.json"),
    ALLOWED_HOSTS: ""
  });
  const disabledApp = createApp({ config: disabledConfig });
  const disabledServer = await new Promise((resolve) => {
    const listener = disabledApp.listen(0, "127.0.0.1", () => resolve(listener));
  });
  try {
    const origin = `http://127.0.0.1:${disabledServer.address().port}`;
    assert.equal((await fetch(`${origin}/admin`)).status, 404);
    assert.equal((await fetch(`${origin}/api/statistics`)).status, 404);
  } finally {
    await new Promise((resolve, reject) => disabledServer.close((error) => error ? reject(error) : resolve()));
  }
});

test("imports a legacy SQLite file read-only without changing it", async () => {
  const dbPath = path.join(tempDirectory, "tinytools.db");
  const jsonPath = path.join(tempDirectory, "from-sqlite.json");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE tools (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
      category TEXT NOT NULL, icon TEXT NOT NULL, route TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE usage_logs (id INTEGER PRIMARY KEY, tool_name TEXT NOT NULL, used_at TEXT NOT NULL);
    CREATE TABLE feedback (id INTEGER PRIMARY KEY, message TEXT NOT NULL, rating INTEGER NOT NULL, created_at TEXT NOT NULL);
    INSERT INTO tools VALUES (1, 'Word Counter', 'Original record', 'Text Tools', '📝',
      '/tools/word-counter', '2025-01-01T00:00:00+00:00');
    INSERT INTO usage_logs VALUES (1, 'Word Counter', '2025-01-02T00:00:00+00:00');
    INSERT INTO feedback VALUES (1, 'Keep this', 4, '2025-01-03T00:00:00+00:00');
  `);
  db.close();
  const store = new JsonStore(jsonPath, dbPath);
  assert.equal(store.getToolByName("Word Counter").description, "Original record");
  assert.equal(store.snapshot().usage_logs[0].tool_name, "Word Counter");
  assert.equal(store.snapshot().feedback[0].message, "Keep this");
  assert.equal(store.listTools().length, 21);
  const readonly = new DatabaseSync(dbPath, { readOnly: true });
  assert.equal(readonly.prepare("SELECT COUNT(*) AS count FROM tools").get().count, 1);
  assert.equal(readonly.prepare("SELECT COUNT(*) AS count FROM usage_logs").get().count, 1);
  readonly.close();
});

test("JSON storage persists records, reseeds new tools and rejects corrupt data", async () => {
  const dataPath = path.join(tempDirectory, "store.json");
  const store = new JsonStore(dataPath);
  const wordCounter = store.getToolByName("Word Counter");
  assert.ok(store.addFavorite("12345678-1234-5678-1234-567812345678", wordCounter.id));
  store.logUsage("Word Counter");
  store.addFeedback("Saved feedback", 5);
  const reopened = new JsonStore(dataPath);
  assert.equal(reopened.snapshot().favorites.length, 1);
  assert.equal(reopened.snapshot().usage_logs.length, 1);
  assert.equal(reopened.snapshot().feedback[0].message, "Saved feedback");

  const document = reopened.snapshot();
  document.tools = document.tools.filter((tool) => tool.name !== "Task Planner");
  await fs.promises.writeFile(dataPath, JSON.stringify(document));
  assert.equal(new JsonStore(dataPath).listTools().length, 21);
  await fs.promises.writeFile(dataPath, "{invalid json", "utf8");
  assert.throws(() => new JsonStore(dataPath), JsonStoreError);
});

test("validates, resizes and compresses supported images in memory", async () => {
  const source = await sharp({
    create: { width: 24, height: 16, channels: 4, background: { r: 100, g: 120, b: 140, alpha: 0.5 } }
  }).png().toBuffer();
  const infoResponse = await request("/api/images/info", {
    method: "POST",
    body: await imageForm(source)
  });
  assert.equal(infoResponse.status, 200);
  assert.deepEqual(await infoResponse.json(), {
    format: "PNG",
    width: 24,
    height: 16,
    original_size: source.length
  });

  const resizeResponse = await request("/api/images/resize", {
    method: "POST",
    body: await imageForm(source, "source.png", { width: "12", height: "8" })
  });
  assert.equal(resizeResponse.status, 200);
  const resized = Buffer.from(await resizeResponse.arrayBuffer());
  assert.deepEqual(await sharp(resized).metadata().then(({ width, height }) => ({ width, height })), { width: 12, height: 8 });
  assert.equal(Number(resizeResponse.headers.get("x-original-size")), source.length);
  assert.equal(Number(resizeResponse.headers.get("x-processed-size")), resized.length);
  assert.match(resizeResponse.headers.get("content-disposition"), /[a-f0-9]{24}\.png/);

  const compressedResponse = await request("/api/images/compress", {
    method: "POST",
    body: await imageForm(source, "source.png", { quality: "60" })
  });
  assert.equal(compressedResponse.status, 200);
  const compressed = Buffer.from(await compressedResponse.arrayBuffer());
  assert.equal((await sharp(compressed).metadata()).format, "webp");
  assert.equal((await sharp(compressed).metadata()).hasAlpha, true);

  assert.equal((await request("/api/images/info", { method: "POST", body: new FormData() })).status, 400);
  assert.equal((await request("/api/images/info", {
    method: "POST",
    body: await imageForm(Buffer.from("not an image"), "bad.png")
  })).status, 400);
  assert.equal((await request("/api/images/resize", {
    method: "POST",
    body: await imageForm(source, "source.png", { width: "0", height: "9" })
  })).status, 400);
  assert.equal((await request("/api/images/compress", {
    method: "POST",
    body: await imageForm(source, "source.png", { quality: "101" })
  })).status, 400);
  const oversized = new FormData();
  oversized.append("image", new Blob([Buffer.alloc(10 * 1024 * 1024 + 1)]), "large.png");
  assert.equal((await request("/api/images/info", { method: "POST", body: oversized })).status, 413);
});

test("sets security headers and only enables configured CORS origins", async () => {
  const response = await request("/healthz");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
  const allowed = await request("/api/tools", { headers: { Origin: "https://allowed.example" } });
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://allowed.example");
  const denied = await request("/api/tools", { headers: { Origin: "https://other.example" } });
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
  const preflight = await request("/api/favorites", {
    method: "OPTIONS",
    headers: { Origin: "https://allowed.example", "Access-Control-Request-Method": "POST" }
  });
  assert.equal(preflight.status, 204);
  const deniedPreflight = await request("/api/favorites", {
    method: "OPTIONS",
    headers: { Origin: "https://other.example", "Access-Control-Request-Method": "POST" }
  });
  assert.equal(deniedPreflight.status, 400);
});

test("rejects insecure production configuration and unsafe paths", () => {
  assert.throws(() => readConfig({
    APP_ENV: "production",
    SECRET_KEY: "",
    JSON_DATA_PATH: path.join(tempDirectory, "data.json"),
    ALLOWED_HOSTS: "tools.example"
  }), /SECRET_KEY/);
  assert.throws(() => readConfig({
    APP_ENV: "production",
    SECRET_KEY: "s".repeat(40),
    JSON_DATA_PATH: "",
    ALLOWED_HOSTS: "tools.example"
  }), /JSON_DATA_PATH/);
  assert.throws(() => readConfig({
    APP_ENV: "production",
    SECRET_KEY: "s".repeat(40),
    JSON_DATA_PATH: "relative.json",
    ALLOWED_HOSTS: "tools.example"
  }), /absolute path/);
  assert.throws(() => readConfig({
    APP_ENV: "production",
    SECRET_KEY: "s".repeat(40),
    JSON_DATA_PATH: path.join(tempDirectory, "data.json"),
    ALLOWED_HOSTS: ""
  }), /ALLOWED_HOSTS/);
  assert.throws(() => readConfig({ APP_ENV: "test", CORS_ORIGINS: "*" }), /CORS_ORIGINS/);
  assert.throws(() => readConfig({
    APP_ENV: "test",
    JSON_DATA_PATH: path.join(__dirname, "..", "static", "data.json")
  }), /static directory/);
  assert.throws(() => readConfig({ APP_ENV: "test", JSON_DATA_PATH: path.join(tempDirectory, "data.db") }), /\.json file/);
});
