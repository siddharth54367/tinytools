"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM } = require("jsdom");

const toolsScript = fs.readFileSync(path.join(__dirname, "../static/js/tools.js"), "utf8");

function openTool(slug) {
  const dom = new JSDOM(`<!doctype html><html><body>
    <section class="tool-intro" data-tool-name="Test tool" data-tool-id="1"><div class="eyebrow">Developer Tools</div></section>
    <section id="toolWorkspace" data-tool="${slug}"><div id="toolPanel"></div><div id="relatedTools"></div>
      <button id="favoriteToggle"></button></section>
  </body></html>`, {
    url: `https://tinytools.test/tools/${slug}`,
    runScripts: "outside-only"
  });
  const { window } = dom;
  const $ = (selector, root = window.document) => root.querySelector(selector);
  const notifications = [];
  window.TinyTools = {
    $,
    escapeHtml: (value) => String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]),
    toast: (message, type) => notifications.push({ message, type })
  };
  window.fetch = async (url) => {
    if (url === "/api/tools") return { ok: true, json: async () => ({ tools: [] }) };
    if (url.startsWith("/api/favorites")) return { ok: true, json: async () => ({ favorites: [] }) };
    return { ok: true, json: async () => ({}) };
  };
  window.eval(toolsScript);
  return { dom, window, $, notifications };
}

test("URL encoder handles Unicode and reports malformed encoded input", async () => {
  const tool = openTool("url-encoder");
  tool.$("#urlInput").value = "Café & tea";
  tool.$("#encodeUrl").click();
  assert.equal(tool.$("#urlResult").textContent, "Caf%C3%A9%20%26%20tea");
  tool.$("#decodeUrl").click();
  assert.equal(tool.$("#urlResult").textContent, "Café & tea");
  tool.$("#urlInput").value = "%Q1";
  tool.$("#decodeUrl").click();
  assert.match(tool.$("#urlResult").textContent, /malformed percent-encoding/);
  assert.ok(tool.$("#urlResult .notice.error"));
  await new Promise((resolve) => setImmediate(resolve));
  tool.dom.window.close();
});

test("UUID generator emits the requested number of valid unique v4 identifiers", async () => {
  const tool = openTool("uuid-generator");
  tool.$("#uuidCount").value = "12";
  tool.$("#generateUuids").click();
  const values = tool.$("#uuidResult").value.split("\n");
  assert.equal(values.length, 12);
  assert.equal(new Set(values).size, 12);
  for (const value of values) assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  tool.$("#uuidCount").value = "101";
  tool.$("#generateUuids").click();
  assert.match(tool.$("#uuidMessage").textContent, /between 1 and 100/);
  await new Promise((resolve) => setImmediate(resolve));
  tool.dom.window.close();
});

test("password generator respects the selected classes, length, and no-selection error", async () => {
  const tool = openTool("password-generator");
  tool.$("#passwordLength").value = "48";
  tool.$("#generatePassword").click();
  const password = tool.$("#passwordResult").value;
  assert.equal(password.length, 48);
  assert.match(password, /[a-z]/);
  assert.match(password, /[A-Z]/);
  assert.match(password, /[0-9]/);
  assert.ok([...password].some((character) => "!@#$%^&*()-_=+[]{};:,.?/|~".includes(character)));
  assert.match(tool.$("#passwordMessage").textContent, /48 characters/);
  for (const selector of ["#passwordLower", "#passwordUpper", "#passwordNumbers", "#passwordSymbols"]) {
    tool.$(selector).checked = false;
  }
  tool.$("#generatePassword").click();
  assert.match(tool.$("#passwordMessage").textContent, /Select at least one/);
  assert.equal(tool.$("#passwordResult").value, "");
  await new Promise((resolve) => setImmediate(resolve));
  tool.dom.window.close();
});
