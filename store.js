"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const TOOLS = [
  ["word-counter", "Word Counter", "Count words, characters, sentences and reading time.", "Text Tools", "📝", "/tools/word-counter"],
  ["character-counter", "Character Counter", "Count characters with or without spaces.", "Text Tools", "🔢", "/tools/character-counter"],
  ["case-converter", "Uppercase & Lowercase", "Switch text between upper, lower and title case.", "Text Tools", "Aa", "/tools/case-converter"],
  ["duplicate-line-remover", "Duplicate Line Remover", "Remove repeated lines while preserving their order.", "Text Tools", "☷", "/tools/duplicate-line-remover"],
  ["text-cleaner", "Text Cleaner", "Remove non-printing characters and tidy pasted text.", "Text Tools", "🧹", "/tools/text-cleaner"],
  ["extra-spaces", "Remove Extra Spaces", "Normalize whitespace and trim every line.", "Text Tools", "↔", "/tools/extra-spaces"],
  ["image-resizer", "Image Resizer", "Resize JPG, PNG and WebP images in your browser session.", "Image Tools", "▧", "/tools/image-resizer"],
  ["image-compressor", "Image Compressor", "Compress images and compare the resulting file size.", "Image Tools", "◩", "/tools/image-compressor"],
  ["image-info", "Image Format Information", "Inspect an image's format, dimensions and file size.", "Image Tools", "ⓘ", "/tools/image-info"],
  ["json-formatter", "JSON Formatter & Validator", "Validate JSON and format it with readable indentation.", "Developer Tools", "{ }", "/tools/json-formatter"],
  ["base64-encoder", "Base64 Encoder", "Encode plain text into Base64.", "Developer Tools", "64", "/tools/base64-encoder"],
  ["base64-decoder", "Base64 Decoder", "Decode Base64 into readable UTF-8 text.", "Developer Tools", "↧", "/tools/base64-decoder"],
  ["pomodoro-timer", "Pomodoro Timer", "Focus in timed sessions with custom work and break lengths.", "Productivity Tools", "◷", "/tools/pomodoro-timer"],
  ["task-planner", "Task Planner", "Plan, edit and track tasks saved on this device.", "Productivity Tools", "✓", "/tools/task-planner"],
  ["percentage-calculator", "Percentage Calculator", "Calculate a percentage of a value or percentage change.", "Math Tools", "%", "/tools/percentage-calculator"],
  ["unit-converter", "Unit Converter", "Convert common length, weight and temperature units.", "Math Tools", "⇄", "/tools/unit-converter"],
  ["colour-palette", "Colour Palette Generator", "Create and copy a fresh five-colour palette.", "Design Tools", "◉", "/tools/colour-palette"],
  ["css-gradient", "CSS Gradient Generator", "Design a live gradient and copy its CSS.", "Design Tools", "◒", "/tools/css-gradient"],
  ["url-encoder", "URL Encoder & Decoder", "Encode or decode URL components safely in your browser.", "Developer Tools", "↗", "/tools/url-encoder"],
  ["uuid-generator", "UUID Generator", "Generate secure random UUID v4 identifiers in your browser.", "Developer Tools", "⠿", "/tools/uuid-generator"],
  ["password-generator", "Password Generator", "Create strong random passwords locally with your browser's secure random generator.", "Productivity Tools", "🔐", "/tools/password-generator"]
];

const COLLECTIONS = ["tools", "favorites", "usage_logs", "feedback", "admin_settings"];
const REQUIRED_FIELDS = {
  tools: ["id", "name", "description", "category", "icon", "route", "created_at"],
  favorites: ["id", "browser_user_id", "tool_id", "created_at"],
  usage_logs: ["id", "tool_name", "used_at"],
  feedback: ["id", "message", "rating", "created_at"],
  admin_settings: ["id", "setting_name", "setting_value"]
};
const STRING_FIELDS = {
  tools: ["name", "description", "category", "icon", "route", "created_at"],
  favorites: ["browser_user_id", "created_at"],
  usage_logs: ["tool_name", "used_at"],
  feedback: ["message", "created_at"],
  admin_settings: ["setting_name", "setting_value"]
};

class JsonStoreError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "JsonStoreError";
  }
}

function utcNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

function emptyDocument() {
  return {
    version: 1,
    tools: [],
    favorites: [],
    usage_logs: [],
    feedback: [],
    admin_settings: [],
    next_ids: { tools: 1, favorites: 1, usage_logs: 1, feedback: 1, admin_settings: 1 }
  };
}

function clone(value) {
  return structuredClone(value);
}

class JsonStore {
  constructor(dataPath, legacySqlitePath = null) {
    this.path = path.resolve(dataPath);
    this.legacySqlitePath = legacySqlitePath ? path.resolve(legacySqlitePath) : path.join(path.dirname(this.path), "tinytools.db");
    this.data = emptyDocument();
    this.initialize();
  }

  initialize() {
    try {
      fs.mkdirSync(path.dirname(this.path), { recursive: true, mode: 0o700 });
      if (fs.existsSync(this.path)) {
        this.data = this.readDocument();
        const oldCount = this.data.tools.length;
        this.seedTools(this.data);
        if (this.data.tools.length !== oldCount) this.writeDocument(this.data);
      } else if (fs.existsSync(this.legacySqlitePath)) {
        this.data = this.importLegacySqlite();
        this.seedTools(this.data);
        this.writeDocument(this.data);
        console.info("Imported legacy SQLite records into JSON data file %s", path.basename(this.path));
      } else {
        this.data = emptyDocument();
        this.seedTools(this.data);
        this.writeDocument(this.data);
      }
    } catch (error) {
      if (error instanceof JsonStoreError) throw error;
      throw new JsonStoreError(`Unable to initialize JSON data file ${this.path}: ${error.message}`, { cause: error });
    }
  }

  readDocument() {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.path, "utf8"));
    } catch (error) {
      throw new JsonStoreError(`Unable to read JSON data file ${this.path}: ${error.message}`, { cause: error });
    }
    if (!data || typeof data !== "object" || Array.isArray(data) || data.version !== 1) {
      throw new JsonStoreError("JSON data file has an unsupported or invalid format.");
    }
    if (COLLECTIONS.some((key) => !Array.isArray(data[key])) || !data.next_ids || typeof data.next_ids !== "object") {
      throw new JsonStoreError("JSON data file is missing required collection data.");
    }
    for (const collection of COLLECTIONS) {
      if (data[collection].some((row) =>
        !row || typeof row !== "object" ||
        !REQUIRED_FIELDS[collection].every((field) => Object.hasOwn(row, field)) ||
        !Number.isSafeInteger(row.id) || row.id < 1 ||
        STRING_FIELDS[collection].some((field) => typeof row[field] !== "string")
      )) {
        throw new JsonStoreError(`JSON data file contains an invalid ${collection} record.`);
      }
    }
    if (
      data.favorites.some((row) => !Number.isSafeInteger(row.tool_id)) ||
      data.feedback.some((row) => !Number.isSafeInteger(row.rating) || row.rating < 1 || row.rating > 5)
    ) {
      throw new JsonStoreError("JSON data file contains invalid numeric record values.");
    }
    if (COLLECTIONS.some((collection) => !Number.isSafeInteger(data.next_ids[collection]) || data.next_ids[collection] < 1)) {
      throw new JsonStoreError("JSON data file contains invalid record counters.");
    }
    return data;
  }

  writeDocument(data) {
    const temporaryPath = path.join(
      path.dirname(this.path),
      `.${path.basename(this.path)}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`
    );
    let descriptor;
    try {
      descriptor = fs.openSync(temporaryPath, "wx", 0o600);
      fs.writeFileSync(descriptor, `${JSON.stringify(data, null, 2)}\n`, "utf8");
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(temporaryPath, this.path);
      fs.chmodSync(this.path, 0o600);
      const directory = fs.openSync(path.dirname(this.path), "r");
      try {
        fs.fsyncSync(directory);
      } finally {
        fs.closeSync(directory);
      }
    } catch (error) {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      try {
        fs.unlinkSync(temporaryPath);
      } catch (cleanupError) {
        if (cleanupError.code !== "ENOENT") console.error("Could not clean up temporary JSON data file:", cleanupError);
      }
      throw new JsonStoreError(`Unable to write JSON data file ${this.path}: ${error.message}`, { cause: error });
    }
  }

  mutate(callback) {
    const updated = clone(this.data);
    const result = callback(updated);
    this.writeDocument(updated);
    this.data = updated;
    return clone(result);
  }

  seedTools(data) {
    const existingRoutes = new Set(data.tools.map((tool) => tool.route));
    for (const [, name, description, category, icon, route] of TOOLS) {
      if (existingRoutes.has(route)) continue;
      const id = data.next_ids.tools;
      data.tools.push({ id, name, description, category, icon, route, created_at: utcNow() });
      data.next_ids.tools = id + 1;
      existingRoutes.add(route);
    }
    this.refreshNextIds(data);
  }

  refreshNextIds(data) {
    for (const collection of COLLECTIONS) {
      const maximum = data[collection].reduce((max, row) => Math.max(max, row.id), 0);
      data.next_ids[collection] = Math.max(data.next_ids[collection] || 1, maximum + 1);
    }
  }

  importLegacySqlite() {
    let source;
    try {
      const { DatabaseSync } = require("node:sqlite");
      source = new DatabaseSync(this.legacySqlitePath, { readOnly: true });
      source.exec("PRAGMA query_only = ON");
      const available = new Set(source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
      const data = emptyDocument();
      for (const collection of COLLECTIONS) {
        if (available.has(collection)) {
          data[collection] = source.prepare(`SELECT * FROM "${collection}" ORDER BY id`).all();
        }
      }
      this.refreshNextIds(data);
      return data;
    } catch (error) {
      throw new JsonStoreError(`Unable to import legacy SQLite data: ${error.message}`, { cause: error });
    } finally {
      source?.close();
    }
  }

  healthCheck() {
    this.readDocument();
    return true;
  }

  listTools(category = "") {
    const tools = category ? this.data.tools.filter((tool) => tool.category === category) : this.data.tools;
    return clone([...tools].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)));
  }

  searchTools(query = "", category = "") {
    const normalized = query.toLocaleLowerCase();
    return clone(this.data.tools
      .filter((tool) => (!category || tool.category === category) && (
        !normalized ||
        tool.name.toLocaleLowerCase().includes(normalized) ||
        tool.description.toLocaleLowerCase().includes(normalized) ||
        tool.category.toLocaleLowerCase().includes(normalized)
      ))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 100));
  }

  categories() {
    const counts = new Map();
    for (const tool of this.data.tools) counts.set(tool.category, (counts.get(tool.category) || 0) + 1);
    return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([category, tool_count]) => ({ category, tool_count }));
  }

  getToolByRoute(route) {
    const tool = this.data.tools.find((item) => item.route === route);
    return tool ? clone(tool) : null;
  }

  getToolById(id) {
    const tool = this.data.tools.find((item) => item.id === id);
    return tool ? clone(tool) : null;
  }

  getToolByName(name) {
    const tool = this.data.tools.find((item) => item.name === name);
    return tool ? clone(tool) : null;
  }

  favoritesFor(browserUserId) {
    const toolsById = new Map(this.data.tools.map((tool) => [tool.id, tool]));
    return clone(this.data.favorites
      .filter((favorite) => favorite.browser_user_id === browserUserId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((favorite) => toolsById.get(favorite.tool_id))
      .filter(Boolean));
  }

  addFavorite(browserUserId, toolId) {
    return this.mutate((data) => {
      if (!data.tools.some((tool) => tool.id === toolId)) return false;
      if (!data.favorites.some((row) => row.browser_user_id === browserUserId && row.tool_id === toolId)) {
        const id = data.next_ids.favorites++;
        data.favorites.push({ id, browser_user_id: browserUserId, tool_id: toolId, created_at: utcNow() });
      }
      return true;
    });
  }

  removeFavorite(browserUserId, toolId) {
    this.mutate((data) => {
      data.favorites = data.favorites.filter((row) => !(row.browser_user_id === browserUserId && row.tool_id === toolId));
      return true;
    });
  }

  logUsage(toolName) {
    return this.mutate((data) => {
      if (!data.tools.some((tool) => tool.name === toolName)) return false;
      const id = data.next_ids.usage_logs++;
      data.usage_logs.push({ id, tool_name: toolName, used_at: utcNow() });
      return true;
    });
  }

  addFeedback(message, rating) {
    this.mutate((data) => {
      const id = data.next_ids.feedback++;
      data.feedback.push({ id, message, rating, created_at: utcNow() });
      return true;
    });
  }

  statistics() {
    const usage = new Map();
    for (const row of this.data.usage_logs) usage.set(row.tool_name, (usage.get(row.tool_name) || 0) + 1);
    const popular = [...usage].sort(([nameA, countA], [nameB, countB]) => countB - countA || nameA.localeCompare(nameB)).slice(0, 5);
    return {
      total_usage: this.data.usage_logs.length,
      popular_tools: popular.map(([tool_name, uses]) => ({ tool_name, uses }))
    };
  }

  adminDashboardData() {
    const usage = new Map();
    for (const row of this.data.usage_logs) usage.set(row.tool_name, (usage.get(row.tool_name) || 0) + 1);
    const popular = [...usage].sort(([nameA, countA], [nameB, countB]) => countB - countA || nameA.localeCompare(nameB)).slice(0, 10);
    return {
      total_usage: this.data.usage_logs.length,
      popular: popular.map(([tool_name, uses]) => ({ tool_name, uses })),
      recent_feedback: clone([...this.data.feedback].sort((a, b) => b.id - a.id).slice(0, 10)),
      tools: this.listTools()
    };
  }

  updateTool(id, name, description) {
    return this.mutate((data) => {
      if (data.tools.some((tool) => tool.id !== id && tool.name === name)) return "duplicate";
      const tool = data.tools.find((item) => item.id === id);
      if (!tool) return "missing";
      tool.name = name;
      tool.description = description;
      return "updated";
    });
  }

  snapshot() {
    return clone(this.data);
  }
}

module.exports = { JsonStore, JsonStoreError, TOOLS };
