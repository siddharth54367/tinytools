"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const dotenv = require("dotenv");

const PROJECT_ROOT = __dirname;
dotenv.config({ path: path.join(PROJECT_ROOT, ".env") });

function readConfig(overrides = {}) {
  const values = { ...process.env, ...overrides };
  const environment = String(values.APP_ENV || "development").trim().toLowerCase();
  if (!["development", "production", "test"].includes(environment)) {
    throw new Error("APP_ENV must be development, production, or test.");
  }

  const rawSecretKey = String(values.SECRET_KEY || "").trim();
  const secretKey = rawSecretKey.startsWith("replace-with-") ? "" : rawSecretKey;
  if (environment === "production" && secretKey.length < 32) {
    throw new Error("Set a unique SECRET_KEY of at least 32 characters for production.");
  }
  const rawAdminSecret = String(values.ADMIN_SECRET || "").trim();
  const adminSecret = rawAdminSecret.startsWith("replace-with-") ? "" : rawAdminSecret;
  if (adminSecret && adminSecret.length < 32 && environment !== "test") {
    throw new Error("Set ADMIN_SECRET to at least 32 characters or leave it unset.");
  }

  const dataPathValue = String(values.JSON_DATA_PATH || "").trim();
  if (environment === "production" && !dataPathValue) {
    throw new Error("Set JSON_DATA_PATH to a file on persistent storage in production.");
  }
  if (environment === "production" && !path.isAbsolute(dataPathValue)) {
    throw new Error("JSON_DATA_PATH must be an absolute path on persistent storage.");
  }
  const dataPath = path.resolve(PROJECT_ROOT, dataPathValue || "instance/tinytools.json");
  if (path.extname(dataPath).toLowerCase() !== ".json") {
    throw new Error("JSON_DATA_PATH must point to a .json file.");
  }
  const staticPath = path.resolve(PROJECT_ROOT, "static");
  if (dataPath === staticPath || dataPath.startsWith(`${staticPath}${path.sep}`)) {
    throw new Error("JSON_DATA_PATH must not be inside the public static directory.");
  }

  const corsOrigins = String(values.CORS_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  for (const origin of corsOrigins) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error("CORS_ORIGINS must contain exact HTTP(S) origins without paths or wildcards.");
    }
    if (
      origin === "*" ||
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.origin !== origin ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error("CORS_ORIGINS must contain exact HTTP(S) origins without paths or wildcards.");
    }
  }

  const allowedHosts = String(values.ALLOWED_HOSTS || "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  if (environment === "production" && !allowedHosts.length) {
    throw new Error("Set ALLOWED_HOSTS to your production hostname(s).");
  }
  if (environment === "production" && allowedHosts.includes("*")) {
    throw new Error("ALLOWED_HOSTS cannot use a wildcard in production.");
  }

  const port = Number(values.PORT || 8000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  const maxUploadBytes = Number(values.MAX_UPLOAD_BYTES || 10 * 1024 * 1024);
  if (!Number.isInteger(maxUploadBytes) || maxUploadBytes < 1 || maxUploadBytes > 10 * 1024 * 1024) {
    throw new Error("MAX_UPLOAD_BYTES must be an integer between 1 and 10485760.");
  }

  return Object.freeze({
    environment,
    secretKey: secretKey || (environment === "test" ? "test-signing-key-not-for-production" : crypto.randomBytes(48).toString("base64url")),
    adminSecret,
    dataPath,
    corsOrigins: Object.freeze(corsOrigins),
    allowedHosts: Object.freeze(allowedHosts),
    port,
    trustProxy: values.TRUST_PROXY === "1" || (environment === "production" && values.TRUST_PROXY !== "0"),
    maxUploadBytes,
    projectRoot: PROJECT_ROOT
  });
}

module.exports = { PROJECT_ROOT, readConfig };
