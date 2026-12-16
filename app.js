"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const cookieSession = require("cookie-session");
const express = require("express");
const helmet = require("helmet");
const nunjucks = require("nunjucks");
const multer = require("multer");
const sharp = require("sharp");
const { PROJECT_ROOT, readConfig } = require("./config");
const { JsonStore, JsonStoreError } = require("./store");
const {
  favoriteSchema,
  feedbackSchema,
  searchQuerySchema,
  toolUpdateSchema,
  usageSchema
} = require("./validation");

const MAX_IMAGE_DIMENSION = 6000;
const MAX_IMAGE_PIXELS = MAX_IMAGE_DIMENSION * MAX_IMAGE_DIMENSION;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

function jsonError(res, message, status = 400) {
  return res.status(status).json({ error: message });
}

function validated(schema, value, res) {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  res.status(422).json({
    error: "Invalid request.",
    details: parsed.error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message
    }))
  });
  return null;
}

function safeEqual(first, second) {
  const left = Buffer.from(String(first));
  const right = Buffer.from(String(second));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function createApp(options = {}) {
  const config = options.config || readConfig(options.environment);
  const store = options.store || new JsonStore(config.dataPath);
  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy) app.set("trust proxy", 1);
  app.locals.store = store;
  app.locals.config = config;

  const nunjucksEnvironment = nunjucks.configure(path.join(PROJECT_ROOT, "templates"), {
    autoescape: true,
    express: app,
    noCache: config.environment === "development"
  });
  const routes = {
    home: "/",
    tools_page: "/tools",
    about: "/about",
    contact: "/contact",
    admin_login: "/admin",
    admin_dashboard: "/admin/dashboard",
    admin_logout: "/admin/logout"
  };
  app.locals.url_for = (endpoint, values = {}) => {
    if (endpoint === "static") {
      const filename = String(values.filename || values.path || "");
      return `/static/${filename.split("/").map(encodeURIComponent).join("/")}`;
    }
    return routes[endpoint] || "/";
  };
  app.locals.render = (res, req, template, context = {}, status = 200) => res.status(status).render(template, {
    ...context,
    request: {
      url: { path: req.path },
      query_params: { get: (name) => req.query[name] || "" }
    },
    session: req.session || {}
  });
  app.locals.nunjucksEnvironment = nunjucksEnvironment;

  app.use(helmet({
    frameguard: { action: "deny" },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:"],
        connectSrc: ["'self'"]
      }
    },
    hsts: false
  }));
  app.use((req, res, next) => {
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    if (req.path.startsWith("/api/") || req.path.startsWith("/admin")) res.setHeader("Cache-Control", "no-store");

    if (config.allowedHosts.length) {
      const hostname = req.hostname.toLowerCase();
      const allowed = config.allowedHosts.some((host) =>
        host.startsWith("*.") ? hostname.endsWith(host.slice(1)) && hostname !== host.slice(2) : hostname === host
      );
      if (!allowed) return jsonError(res, "Invalid host header.", 400);
    }

    const origin = req.get("Origin");
    if (origin && config.corsOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-CSRF-Token");
      res.setHeader("Access-Control-Expose-Headers", "X-Original-Size, X-Processed-Size");
      res.vary("Origin");
    }
    if (req.method === "OPTIONS" && origin) {
      if (!config.corsOrigins.includes(origin)) return jsonError(res, "CORS origin is not allowed.", 400);
      return res.status(204).end();
    }
    next();
  });
  app.use(express.json({ limit: "1mb", strict: true }));
  app.use(express.urlencoded({ extended: false, limit: "10kb", parameterLimit: 20 }));
  app.use(cookieSession({
    name: "tinytools_session",
    keys: [config.secretKey],
    maxAge: 12 * 60 * 60 * 1000,
    httpOnly: true,
    sameSite: "lax",
    secure: config.environment === "production",
    signed: true
  }));

  const imageUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadBytes, files: 1, fields: 2, fieldSize: 100 }
  });

  app.use("/static", express.static(path.join(PROJECT_ROOT, "static"), {
    dotfiles: "deny",
    index: false,
    fallthrough: true
  }));

  app.get("/healthz", (_req, res) => {
    try {
      store.healthCheck();
      return res.json({ status: "ok", schema_version: "json-v1" });
    } catch (error) {
      console.error("Health check JSON store read failed:", error);
      return res.status(503).json({ status: "unhealthy" });
    }
  });

  app.get("/", (req, res) => app.locals.render(res, req, "index.html"));
  app.get("/tools", (req, res) => app.locals.render(res, req, "tools.html"));
  app.get("/tools/:slug", (req, res, next) => {
    if (!/^[a-z0-9-]{1,60}$/.test(req.params.slug)) return next(new HttpError(404, "Page not found."));
    const tool = store.getToolByRoute(`/tools/${req.params.slug}`);
    if (!tool) return next(new HttpError(404, "Page not found."));
    return app.locals.render(res, req, "tool_detail.html", {
      tool,
      toolSlug: req.params.slug
    });
  });
  app.get("/about", (req, res) => app.locals.render(res, req, "about.html"));
  app.get("/contact", (req, res) => app.locals.render(res, req, "contact.html"));
  app.post("/contact", (req, res, next) => {
    const payload = validated(feedbackSchema, req.body, res);
    if (!payload) return;
    try {
      store.addFeedback(payload.message, payload.rating);
      return res.status(201).json({ message: "Thanks for your feedback." });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/api/tools", (req, res) => {
    const category = req.query.category ?? "";
    if (typeof category !== "string" || category.length > 60) {
      return res.status(422).json({ error: "Invalid request.", details: [{ field: "category", message: "Must be 60 characters or fewer." }] });
    }
    return res.json({ tools: store.listTools(category.trim()) });
  });
  app.get("/api/tools/search", (req, res) => {
    const query = validated(searchQuerySchema, req.query, res);
    if (!query) return;
    return res.json({ tools: store.searchTools(query.q.trim(), query.category.trim()) });
  });
  app.get("/api/tools/categories", (_req, res) => res.json({ categories: store.categories() }));

  app.get("/api/favorites", (req, res) => {
    const browserUserId = req.query.browser_user_id;
    if (typeof browserUserId !== "string") {
      return res.status(422).json({ error: "Invalid request.", details: [{ field: "browser_user_id", message: "Required." }] });
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(browserUserId)) {
      return jsonError(res, "A valid browser_user_id is required.", 400);
    }
    return res.json({ favorites: store.favoritesFor(browserUserId) });
  });
  app.post("/api/favorites", (req, res, next) => {
    const payload = validated(favoriteSchema, req.body, res);
    if (!payload) return;
    if (!store.getToolById(payload.tool_id)) return jsonError(res, "Tool not found.", 404);
    try {
      store.addFavorite(payload.browser_user_id.toLowerCase(), payload.tool_id);
      return res.status(201).json({ message: "Favorite saved." });
    } catch (error) {
      return next(error);
    }
  });
  app.delete("/api/favorites", (req, res, next) => {
    const payload = validated(favoriteSchema, req.body, res);
    if (!payload) return;
    try {
      store.removeFavorite(payload.browser_user_id.toLowerCase(), payload.tool_id);
      return res.json({ message: "Favorite removed." });
    } catch (error) {
      return next(error);
    }
  });
  app.post("/api/usage", (req, res, next) => {
    const payload = validated(usageSchema, req.body, res);
    if (!payload) return;
    try {
      if (!store.logUsage(payload.tool_name)) return jsonError(res, "Tool not found.", 404);
      return res.json({ message: "Usage recorded." });
    } catch (error) {
      return next(error);
    }
  });

  function isAdmin(req, res, unauthenticatedStatus = 401) {
    if (!config.adminSecret) {
      jsonError(res, "Not found.", 404);
      return false;
    }
    if (!req.session?.is_admin) {
      jsonError(res, "Admin session expired. Sign in again.", unauthenticatedStatus);
      return false;
    }
    return true;
  }

  app.get("/api/statistics", (req, res) => {
    if (!isAdmin(req, res, 404)) return;
    return res.json(store.statistics());
  });
  app.post("/api/feedback", (req, res, next) => {
    const payload = validated(feedbackSchema, req.body, res);
    if (!payload) return;
    try {
      store.addFeedback(payload.message, payload.rating);
      return res.status(201).json({ message: "Thanks for your feedback." });
    } catch (error) {
      return next(error);
    }
  });

  function parseImage(req) {
    const file = req.file;
    if (!file || !file.originalname) throw new HttpError(400, "Choose an image to upload.");
    if (file.originalname.length > 255) throw new HttpError(400, "Invalid filename.");
    if (!file.buffer.length) throw new HttpError(400, "Image must be between 1 byte and 10 MB.");

    let metadata;
    try {
      metadata = sharp(file.buffer, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" }).metadata();
    } catch (error) {
      throw new HttpError(400, "The uploaded file is not a valid supported image.");
    }
    return metadata.then((image) => {
      const formats = { jpeg: "JPEG", png: "PNG", webp: "WEBP" };
      if (!formats[image.format]) throw new HttpError(400, "Only JPEG, PNG and WebP images are supported.");
      const swapDimensions = [5, 6, 7, 8].includes(image.orientation);
      const width = swapDimensions ? image.height : image.width;
      const height = swapDimensions ? image.width : image.height;
      if (!width || !height || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
        throw new HttpError(400, "Image dimensions must not exceed 6000 × 6000 pixels.");
      }
      return { file, format: formats[image.format], width, height };
    }).catch((error) => {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, "The uploaded file is not a valid supported image.");
    });
  }

  function imageDownload(res, buffer, originalSize, format) {
    const extension = format === "JPEG" ? "jpg" : format.toLowerCase();
    const mediaType = format === "JPEG" ? "image/jpeg" : `image/${format.toLowerCase()}`;
    res.set({
      "Content-Type": mediaType,
      "Content-Disposition": `attachment; filename="${crypto.randomBytes(12).toString("hex")}.${extension}"`,
      "X-Original-Size": String(originalSize),
      "X-Processed-Size": String(buffer.length),
      "Access-Control-Expose-Headers": "X-Original-Size, X-Processed-Size",
      "Cache-Control": "no-store"
    });
    return res.send(buffer);
  }

  app.post("/api/images/info", imageUpload.single("image"), async (req, res, next) => {
    try {
      const image = await parseImage(req);
      return res.json({
        format: image.format,
        width: image.width,
        height: image.height,
        original_size: image.file.size
      });
    } catch (error) {
      return next(error);
    }
  });
  app.post("/api/images/resize", imageUpload.single("image"), async (req, res, next) => {
    try {
      const image = await parseImage(req);
      const width = Number(req.body.width);
      const height = Number(req.body.height);
      if (!Number.isInteger(width) || !Number.isInteger(height)) {
        throw new HttpError(400, "Enter valid width and height in pixels.");
      }
      if (width < 1 || width > MAX_IMAGE_DIMENSION || height < 1 || height > MAX_IMAGE_DIMENSION) {
        throw new HttpError(400, "Width and height must be between 1 and 6000 pixels.");
      }
      let processor = sharp(image.file.buffer, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" })
        .rotate()
        .resize(width, height, { fit: "fill" });
      if (image.format === "JPEG") processor = processor.jpeg({ quality: 85, mozjpeg: true });
      else if (image.format === "PNG") processor = processor.png({ compressionLevel: 9, adaptiveFiltering: true });
      else processor = processor.webp({ quality: 85, effort: 5 });
      const output = await processor.toBuffer();
      return imageDownload(res, output, image.file.size, image.format);
    } catch (error) {
      return next(error);
    }
  });
  app.post("/api/images/compress", imageUpload.single("image"), async (req, res, next) => {
    try {
      const image = await parseImage(req);
      const quality = Number(req.body.quality ?? "75");
      if (!Number.isInteger(quality)) throw new HttpError(400, "Quality must be a number from 20 to 95.");
      if (quality < 20 || quality > 95) throw new HttpError(400, "Quality must be from 20 to 95.");
      const outputFormat = image.format === "PNG" ? "WEBP" : image.format;
      let processor = sharp(image.file.buffer, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" }).rotate();
      if (outputFormat === "JPEG") processor = processor.jpeg({ quality, mozjpeg: true });
      else if (outputFormat === "PNG") processor = processor.png({ compressionLevel: 9, adaptiveFiltering: true });
      else processor = processor.webp({ quality, effort: 5 });
      const output = await processor.toBuffer();
      return imageDownload(res, output, image.file.size, outputFormat);
    } catch (error) {
      return next(error);
    }
  });

  function ensureCsrf(req) {
    if (!req.session.csrf_token) req.session.csrf_token = crypto.randomBytes(32).toString("base64url");
    return req.session.csrf_token;
  }

  function renderAdmin(req, res, context = {}, status = 200) {
    return app.locals.render(res, req, "admin.html", {
      ...context,
      csrfToken: ensureCsrf(req)
    }, status);
  }

  app.get("/admin", (req, res) => {
    if (!config.adminSecret) return next404(res);
    if (req.session?.is_admin) return res.redirect(303, "/admin/dashboard");
    return renderAdmin(req, res);
  });
  app.post("/admin", (req, res, next) => {
    if (!config.adminSecret) return next404(res);
    const expectedToken = req.session?.csrf_token || "";
    if (!expectedToken || !safeEqual(req.body?.csrf_token || "", expectedToken)) {
      return renderAdmin(req, res, { login_error: "Your sign-in form expired. Refresh and try again." }, 400);
    }
    if (!safeEqual(req.body?.secret || "", config.adminSecret)) {
      return renderAdmin(req, res, { login_error: "The admin secret is incorrect." }, 401);
    }
    try {
      req.session = null;
      req.session = {
        is_admin: true,
        csrf_token: crypto.randomBytes(32).toString("base64url")
      };
      return res.redirect(303, "/admin/dashboard");
    } catch (error) {
      return next(error);
    }
  });
  app.get("/admin/dashboard", (req, res) => {
    if (!config.adminSecret) return next404(res);
    if (!req.session?.is_admin) return res.redirect(303, "/admin");
    const dashboard = store.adminDashboardData();
    dashboard.recent_feedback = dashboard.recent_feedback.map((item) => ({
      ...item,
      stars: `${"★".repeat(item.rating)}${"☆".repeat(5 - item.rating)}`
    }));
    return renderAdmin(req, res, { is_admin: true, ...dashboard });
  });
  app.post("/admin/tools/update", (req, res) => {
    if (!config.adminSecret) return jsonError(res, "Not found.", 404);
    if (!req.session?.is_admin) return jsonError(res, "Admin session expired. Sign in again.", 401);
    if (!req.session.csrf_token || !safeEqual(req.get("X-CSRF-Token") || "", req.session.csrf_token)) {
      return jsonError(res, "Your session token is missing or expired. Refresh and try again.", 400);
    }
    const payload = validated(toolUpdateSchema, req.body, res);
    if (!payload) return;
    try {
      const result = store.updateTool(payload.id, payload.name, payload.description);
      if (result === "missing") return jsonError(res, "Tool not found.", 404);
      if (result === "duplicate") return jsonError(res, "A tool already uses that name.", 409);
      return res.json({ message: "Tool updated." });
    } catch (error) {
      return handleRouteError(error, res);
    }
  });
  app.post("/admin/logout", (req, res) => {
    if (!config.adminSecret || !req.session?.is_admin) return res.redirect(303, "/admin");
    if (!req.session.csrf_token || !safeEqual(req.body?.csrf_token || "", req.session.csrf_token)) {
      return jsonError(res, "Your session token is missing or expired. Refresh and try again.", 400);
    }
    req.session = null;
    return res.redirect(303, "/admin");
  });

  const apiPaths = {
    "/api/tools": { get: { summary: "List tools", responses: { 200: { description: "Tool catalog" } } } },
    "/api/tools/search": { get: { summary: "Search tools", responses: { 200: { description: "Matching tools" } } } },
    "/api/tools/categories": { get: { summary: "List categories", responses: { 200: { description: "Tool categories" } } } },
    "/api/favorites": {
      get: { summary: "List browser favorites", responses: { 200: { description: "Favorites" } } },
      post: { summary: "Save a favorite", responses: { 201: { description: "Saved" } } },
      delete: { summary: "Remove a favorite", responses: { 200: { description: "Removed" } } }
    },
    "/api/usage": { post: { summary: "Record tool usage", responses: { 200: { description: "Recorded" } } } },
    "/api/statistics": { get: { summary: "Get admin statistics", responses: { 200: { description: "Usage statistics" } } } },
    "/api/feedback": { post: { summary: "Submit feedback", responses: { 201: { description: "Accepted" } } } },
    "/api/images/info": { post: { summary: "Inspect an image", responses: { 200: { description: "Image metadata" } } } },
    "/api/images/resize": { post: { summary: "Resize an image", responses: { 200: { description: "Processed image" } } } },
    "/api/images/compress": { post: { summary: "Compress an image", responses: { 200: { description: "Processed image" } } } }
  };
  app.get("/openapi.json", (_req, res) => res.json({
    openapi: "3.1.0",
    info: { title: "TinyTools Pro API", version: "2.0.0", description: "A free collection of privacy-conscious everyday tools." },
    paths: apiPaths
  }));
  const docsPage = (title) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title} — TinyTools Pro</title><body style="font:16px system-ui;max-width:760px;margin:4rem auto;padding:0 1rem;background:#0b0d12;color:#fff"><h1>${title}</h1><p>Explore the TinyTools Pro JSON API specification.</p><p><a style="color:#25c6d5" href="/openapi.json">Open the OpenAPI 3.1 specification</a></p><p><a style="color:#25c6d5" href="/">Return to TinyTools Pro</a></p></body></html>`;
  app.get("/docs", (_req, res) => res.type("html").send(docsPage("API documentation")));
  app.get("/redoc", (_req, res) => res.type("html").send(docsPage("API reference")));

  app.use((req, res, next) => {
    if (req.path.startsWith("/api/")) return jsonError(res, "Endpoint not found.", 404);
    next(new HttpError(404, "Not found."));
  });

  function next404(res) {
    return res.status(404).type("text").send("Not found.");
  }

  function handleRouteError(error, res) {
    if (error instanceof JsonStoreError) {
      console.error("JSON data operation failed:", error);
      return jsonError(res, "Stored data is temporarily unavailable. Please try again.", 500);
    }
    if (error instanceof HttpError) return jsonError(res, error.message, error.status);
    console.error("Unhandled server error:", error);
    return jsonError(res, "An internal server error occurred. Please try again.", 500);
  }

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof multer.MulterError) {
      if (error.code === "LIMIT_FILE_SIZE") return jsonError(res, "The upload exceeds the 10 MB limit.", 413);
      if (error.code === "LIMIT_UNEXPECTED_FILE" || error.code === "LIMIT_FILE_COUNT") return jsonError(res, "Choose one image to upload.", 400);
      return jsonError(res, "Invalid image upload.", 400);
    }
    if (error instanceof JsonStoreError) {
      console.error("JSON data operation failed:", error);
      return jsonError(res, "Stored data is temporarily unavailable. Please try again.", 500);
    }
    if (error instanceof HttpError) {
      if (req.path.startsWith("/api/")) return jsonError(res, error.message, error.status);
      return res.status(error.status).type("text").send(error.message);
    }
    if (error?.type === "entity.too.large") return jsonError(res, "The request exceeds the 10 MB limit.", 413);
    if (error?.type === "entity.parse.failed") return jsonError(res, "Invalid JSON request body.", 400);
    console.error(`Unhandled server error for ${req.method} ${req.path}:`, error);
    if (req.path.startsWith("/api/") || req.path.startsWith("/admin")) {
      return jsonError(res, "An internal server error occurred. Please try again.", 500);
    }
    return res.status(500).type("text").send("An internal server error occurred. Please try again.");
  });

  return app;
}

module.exports = { createApp, HttpError };
